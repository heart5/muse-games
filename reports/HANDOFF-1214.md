# T1 实验现场交接卡（2026-12-14 · 新会话无缝续接用）

> **用法**：新会话开工 → 读本卡 → 按「第一步」查 A/B 进度 → 继续。
> 成果不靠旧会话历史，全在 Joplin；本卡是唯一的现场快照。
> **✅ 已结案 2026-12-15 00:58**：空对照通过；v1 A/B = 50.0%（400:400）、v2 A/B = 50.0%（392:392/784局）；
> 两引擎均 **inconclusive（中性）**，按治理 §11.2 已执行三清理退役（删 `GD_MCTS_TRIBUTE_PINS` 分支+测试+账本标 retired）。
> 清理后与 T1 前逐字节一致、全套门禁绿（142/142、确定性12/12、契约14/14、模块16/16）。
> **本话题已完成，无需再续接。** 最终结论见 `reports/t1-s4-ab-1214.md`（已同步 Joplin）。

---

## ✅ 空对照结果（已完成，门禁通过）

```
{"games":80,"highWin":39,"lowWin":41,"errs":0,"rate":"48.75%","check":{"ok":true,"delta":0.0125,"reason":"空对照 50% 门禁通过"}}
```
胜率 48.75%（偏离 50% 仅 1.25 点，band=0.08），耗时 76.9 分钟。**门禁健康，A/B 数字可信。**

## 第一步：查 A/B 进度

```bash
cat /tmp/v2ab.log | grep -vE "就绪|^$" | tail -15     # v2 进度（v1 已完成，日志 /tmp/v1ab.log）
ps -eo pid,etime,args 2>/dev/null | grep cluster.mjs | grep -v grep  # 本机 cluster 主进程
ssh tc 'ps -eo pid,args | grep experiment_worker | grep -v grep'      # TC 节点 worker
ssh hcxbaiyefeng 'ps -eo pid,args | grep experiment_worker | grep -v grep'  # HCX 节点 worker
```

v1 A/B 已完成（主进程已退出）；v2 A/B 主进程 PID 27883，6 节点在跑（WSL 掉线待恢复）。
若本机重启导致 cluster 主进程丢失：各节点 worker 会继续但无人汇总，需重跑第二步命令重新发起（会从头跑）。
⚠️ WSL 走反向隧道 12424，手机重启后断；`ensure-reverse.sh` 管的是 12425（本机对外），不覆盖 WSL。修复 WSL 链路是独立话题，勿在集群运行中折腾。

## 第二步：v2 A/B（等 v1 跑完再起，避免抢算力）

见下方命令模板，把 `--engine v1` 换成 `--engine v2`。v2 慢（4.6s/决策），400 对约数小时。

> ⚠️ 本机（手机 proot）重启会清空本机 `/tmp`——日志 `/tmp/v1ab.log` 会丢，属正常，
> **不影响其它主机上的实验**。续接以集群标准输出/账本为准。

---

## 第二步：跑正式 A/B（空对照通过后）

**重活去强主机**——用集群（7 节点），而且**必须加 `--no-selfcheck`**，
否则集群会在本机先跑一遍空对照（本机弱 CPU + 80 局 = 数小时，白烧）。

```bash
cd /root/workspace/MUSE/guandan/muse-games
# v1（快，675ms/决策）
DSH_CLUSTER_LAN=0 node /root/workspace/dsh-cluster/bin/cluster.mjs \
  --root . --task experiment --spec mcts-tribute-pins \
  --engine v1 --games 400 --tier 4 --no-selfcheck --shard-timeout 7200000

# v2（慢，4.6s/决策；性能优化后已可用）
DSH_CLUSTER_LAN=0 node /root/workspace/dsh-cluster/bin/cluster.mjs \
  --root . --task experiment --spec mcts-tribute-pins \
  --engine v2 --games 400 --tier 4 --no-selfcheck --shard-timeout 7200000
```

**核对 `games` 字段 = 请求局数**（掉线节点不补局，曾出请求480只产94局）。
每次跑完按 `docs/cluster-usage.jsonl` 记账。

---

## 第三步：判定 + 落纸 + 账本（跑前已锁定门槛，不许事后改）

| 判定 | 条件 |
|---|---|
| **正向** | 胜率 ≥53% **且** CI 下界 >50% |
| **负向** | 胜率 ≤47% **且** CI 上界 <50% |
| **其余** | inconclusive |

- 报告写到 `reports/t1-s4-ab-1214.md`（或新日期），含：数字/CI/p值/verdict + 确定性证据。
- 账本 `dsh.experiments.json` 的 `mcts-tribute-pins` 回填 `conclusion` + `result`。
- 正向 → 评估是否推广/改默认；负向或 inconclusive → 按治理 §11.2 三清理退役（删分支/删 flag/更新账本）。
- 发布：`md2note sync <报告> --notebook programer --no-suffix && ssh tc "joplin sync"`。
- 提交：`git commit` + `git push origin main`（当前 origin/main = `4814921`）。

---

## 背景（为什么做这个实验）

- 用户实战体感：进贡会改变牌型结构；末游贡出最大牌 → 头游手里必含那张，是**已知事实**。
- 现状缺口：`mcts.js` 均匀采样把进贡牌当未知，生成"头游没那张牌"的不可能世界 → rollout 收益偏。
- 实现：`GD_MCTS_TRIBUTE_PINS`（默认0）把进贡先验作采样硬约束；开关开时 5/5 局行为改变，默认关逐字节零变化。

## 关键路径（源码/报告）

| 用途 | 位置 |
|---|---|
| 实验总索引 | `reports/_archive/INDEX-1214.md`（已被归档；Joplin《2026-12-14 工作日 · 报告总索引》） |
| 可行性分析 | `reports/t1-tribute-pins-feasibility-1214.md` |
| S2 纯函数 | `reports/t1-s2-tributepins-1214.md` |
| S3 采样接入 | `reports/t1-s3-sampling-integration-1214.md` |
| 性能诊断/优化 | `reports/v2-tier4-perf-diagnosis-1214.md`、`v2-perf-opt-1214.md` |
| 空对照工具修复 | `reports/abcore-control-halfcost-1214.md` |
| 源码 | `games/guandan/engines/shared/mcts.js`（tributePins/applyTributePins/resolveLeadTopK）、`engines/v2/base.js`（before 提出循环） |
| 账本/配置 | `dsh.experiments.json`（38条，含 mcts-tribute-pins control=true）、`dsh.cluster.json`（已重生成） |

## 提交链（origin/main = `4814921`）

`fc782ec`(glob修复) → `fb50cc6`(进贡先验) → `48da07f`(性能优化) → `4814921`(空对照减半+账本)

## 生产状态

HCX 生产 `61470ee`，未同步本轮提交。**安全**：本轮改动全是默认关或纯性能/工具，不改变生产行为。
是否部署留到 T1 结论出来后统一决定。

## 易踩的坑（都真实发生过）

1. **本机跑重活**：v2 tier4 单次 4.6s，80 局数小时——必须用 WSL/集群，别用本机。
2. **集群默认先跑本地空对照**：不加 `--no-selfcheck` 会在本机白烧，务必加。
3. **空对照只跑 6 对就判 FAIL**：样本不足（±16.7%），20 对才是 10:10。别拿小样本下结论。
4. **WSL 查 node 用非交互 ssh**：PATH 不全会误判"没 node"，用 `bash -lc`。
5. **杀进程只认 PID**：别用 `pkill -f`（会误杀自己）。
