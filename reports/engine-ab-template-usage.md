# 固定种子配对镜像 A/B 模板使用说明

工具：`tools/engine_ab_template.mjs`（纯增量，不改动现有工具/生产路径；本说明文件位于 `reports/engine-ab-template-usage.md`）。
底层唯一复用 `tools/arena_core.mjs` 的 `runGame` 与 `tools/eval_core.mjs` 的 `arenaSeed` / `isSwap` / `winnerIsEven` / `complementCheck`，不重写牌规或决策。

## 1. 本机冒烟（先做，铁律 7/11）

```bash
cd /data/work/muse-games
export PATH=/data/sbase/opt/node24/bin:$PATH
# 空对照（--engine-a == --engine-b）：必须 ~50% 且镜像两局逐字节一致
node tools/engine_ab_template.mjs --engine-a v2 --engine-b v2 --start 0 --count 2 \
  --tier 5 --mirror --control empty --det-groups 1 --out /tmp/ab_control.json
# 正式引擎对（v3 需 HCX 决策服务；正式对比用 --control none）
GD_DECIDE_HOST=127.0.0.1:7101 node tools/engine_ab_template.mjs \
  --engine-a v3 --engine-b v2 --start 0 --count 2 --tier 5 --mirror \
  --control none --det-groups 0 --out /tmp/ab_smoke.json
```

参数：`--engine-a` / `--engine-b`（引擎 id：v1/v2/v3）、`--start`（起始 pair 索引）、`--count`（pair 数）、`--tier`（1..5 同档）、`--mirror`（默认 true，每 pair 跑 A@B 与 B@A 两局同 seed 镜像）、`--control`（`empty`，空对照）、`--out <json>`（可选结果落盘）、`--det-groups`（确定性自检组数，默认 min(3,count)）。
`--mirror` 下每 pair 产 2 局；`count` 按 pair 计。`--control empty` 要求 A===B，用于验证工具无偏（A 胜率 ~50%，且同 seed 两镜像逐字节一致）。

输出 JSON 关键字段：`games`/`expectedGames`/`errs`、`aWin`/`bWin`/`aRate`/`aRatePct`、`ci95Wilson`（Wilson 95% CI）、`attrAeven`/`attrAodd`/`attributionCheck`（A@B 与 B@A 互补）、`emptyControl`（空对照率与逐字节一致率）、`determinism`（同 seed 连跑两次逐字节一致组数）。末行只输出单行 JSON，兼容 `dsh-cluster` 的 `resultSchema`（`highWin=aWin`、`lowWin=bWin`、`games`、`errs`）。**退出码 0 = games 达预期且 err=0；1 = 有 err 或缺局**（集群侧据此判失败并重跑，禁止拿残缺数据判定）。

## 2. 扩展到 400 对（dsh-cluster）

`dsh.cluster.json`（本机集群根 `/root/workspace/MUSE/guandan/muse-games` 与 HCX `/data/work/muse-games` **必须同步**）已把 `v3ab` 升级为 `worker=tools/engine_ab_template.mjs`，`argTemplate=['--start','{{start}}','--count','{{count}}','--tier','{{tier}}','--engine-a','{{engineA}}','--engine-b','{{engineB}}','--mirror','--control','none','--det-groups','0','{{extraArgs}}']`，`runner=ab`、`unit=1`、`resultSchema`/`reduce.sum` 累加 `games/lowWin/highWin/errs`、`envPassthrough` 含 `GD_DECIDE_HOST`/`GD_DECIDE_PORT`/`GD_DECIDE_URL`/`GD_V3_HISTORY` 等。集群调度器 `/root/workspace/dsh-cluster/bin/cluster.mjs` 会把 `--engine A@B` 拆成 `engineA=A`、`engineB=B` 注入模板变量。空对照与确定性自检单独按 §1 本地跑，不进集群正式段。

```bash
DSH=/root/workspace/dsh-cluster/bin/cluster.mjs
DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=<HCX公网主机> node $DSH \
  --root /root/workspace/MUSE/guandan/muse-games --probe
# 400 对（800 局），按节点自适应分片并行；tier5 建议 --shard-timeout 1800000
DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=<HCX公网主机> node $DSH \
  --root /root/workspace/MUSE/guandan/muse-games \
  --task v3ab --games 400 --tier 5 --engine v3@v2 \
  --no-selfcheck --chunk 8 --shard-timeout 1800000
```

注意：
- **代码 hash 漂移是最大坑**：`sync.mjs` 按 `bundleHash(ROOT, hashDirs, ['data/bc_model.json'])` 生成远端目录 `~/dshcluster/<hash>/`。若本机集群根漏同步 `tools/engine_ab_template.mjs` 或未改 `dsh.cluster.json`，节点会继续跑旧 hash 目录里的 `v3_vs_v1_arena.mjs`，`--engine-a/--engine-b` 被忽略、1 单位=1 局，得出伪胜率（2026-12-26 曾出现 41.0% / 42.38% 两轮作废结果）。开跑前务必核对两端文件一致、`task.start` 的 hash 与本地 `bundleHash` 相同，并抽查节点命令行确为 `engine_ab_template.mjs --engine-a v3 --engine-b v2`。
- 若 `v3` 参与对比，所有节点须能访问 `GD_DECIDE_HOST:7101`（HCX 决策服务，默认 127.0.0.1，跨机需显式设公网 host；HCX 侧须 `GD_DECIDE_HOST=0.0.0.0` + ufw 限源白名单含各节点公网出口 IP，**含 HCX 自身公网出口以支持 hairpin**），且 `GD_V3_HISTORY` 等影响行为的 env 必须与对照一致（默认开，见 `games/guandan/engines/v3.js`）。
- 非 192.168.60.x 网段必须 `DSH_CLUSTER_LAN=0`；节点失败/掉线不补局，收尾必须检查累计 `games == expectedGames`（400 对 × 2 = 800 局）、`starts` 覆盖 `0..392` 且 `errs == 0`，不足即用 `--resume <taskId>` 补缺（见 `docs/L1-HANDOFF.md` §2）。
- 集群跑分后按 `docs/cluster-usage.jsonl` 记账（时间/用途/局数/节点/耗时/结果/hash）。
- HCX tier5 单局 CPU 开销较大（实测同机 v2/v3 单局约 70~270 秒，含 MCTS 搜索与 v3 HTTP 决策），400 对必须走多机集群，不要单机串行硬跑。

## 3. 预注册验收判据（治理铁律 7/9/11/15）

| 门禁 | 判据 | 依据 |
|---|---|---|
| 空对照先行 | `--engine-a == --engine-b` 的空对照胜率 ~50%（落在 50%±5 以内，与 400 对噪声一致），且镜像两局逐字节一致 | 铁律 7；`reports/v3-ab-final-1215.md` 空对照口径 |
| 正式强度 | A 胜率 ≥ 53%，且 Wilson 95% CI 下界 > 50% | 4xx 对统计纪律（铁律 2）、验收阈值 |
| 归属自检 | 同档/空对照：`attrAeven.rate + attrAodd.rate ≈ 1`（`attributionCheck.ok`）；强引擎差 A/B：两臂都是 A 方胜率、应各自趋近 1，改判对称 `|attrAeven - attrAodd| ≤ 0.08`（如 12-28 C1 为 0.9125/0.8825，差 0.0300，sum=1.795 属预期，不是失败） | 铁律 9、`eval_core.complementCheck`；12-28 C1 实测修订 |
| 确定性 | `determinism.ok == true`（同 seed 连跑两次 winner/steps/history/手牌/结果逐字节一致） | 铁律 11 升级、`tools/check_determinism.mjs` 同口径；建议同时附 `node tools/check_determinism.mjs` 证据 |
| 完整性 | `games == expectedGames`、`errs == 0`，退出码 0 | 防掉线节点残缺数据 |
| 分流处置 | 默认逐字节等价的结构性修复无需新 A/B（须附逐字节等价证据，铁律 15）；P-1 共享层行为改动必须过本 400 对中性 A/B 才可上线 | 铁律 15 |

任一门禁不满足即判中性或负向，不得按“采纳更强引擎”上线；结论落纸后按治理 §11.2 限时退役中性/负向开关。

## 4. 已执行实测（2026-12-26）

`v3@v2` 400 对 / 800 局 tier5：**78.62%（629:171）**，Wilson CI95 [75.65%, 81.33%]，z=16.19，err=0，50/50 段全覆盖；空对照 50.0%（镜像逐字节一致 2/2）、`check_determinism.mjs` 12/12、归属互补 `sum=1` 全过。详见 `reports/engine-ab-v3-vs-v2-20261226.md`。
