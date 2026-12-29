# C1 · `GD_V3_L0_POST` 真 ON/OFF 400 对复核结果（2026-12-29）

## 1. 结论

**中性（略负），原「C1 开关显著提升棋力」的采纳依据不成立。** 400 对 / 800 局固定种子镜像（`v3@v3`，tier5，`GD_V3_L0_POST=1` vs `0`），ON **394 : 406** OFF = **49.25%**，Wilson CI95 **[45.80%, 52.71%]**，err=0，未达预注册正向门槛（≥53% 且 CI 下界 >50%）。

**生产处置**：按「不擅动生产服务」红线，**维持生产现状不变**（`GD_V3_L0_POST` 默认开、`=0` 可回退），把「是否回退默认关」的决策交回用户。

## 2. 旧 89.75% 为何不是 C1 开关证据

旧 400 对任务 `20261228-211416-d69583b6` 是 `v3ab --engine v3@v2` + 全局 `GD_V3_L0_POST=1`：**无 C1 OFF 臂**，89.75%（718:82）衡量的是 `v3+C1` 对 `v2` 的强度，不是 C1 开关增益。20 对两进程真差分（`/tmp/c1_hist_diff.mjs`，`GD_V3_L0_POST=0/1`）11 局历史不同、5 局胜负翻转，但按对 8→7 净零（OFF v3 胜 9/40、ON v3 胜 9/40），只证非死开关/修具体失误。旧报告已加「口径订正」（`reports/c1-l0-post-ab-20261228.md`）。

## 3. 修复与门禁证据

| 项 | 证据 |
|---|---|
| 读取时机 | `games/guandan/engines/v3.js` 删模块级 `V3_L0_POST`，`postprocessL0` 每次实时 `resolveV3L0Post()`；账本 `readTiming=per-decision`；单测 `v3.test.js` 34/34（含同进程切 env 翻转回归） |
| H6 防线 | `tools/ab_collide.mjs` 已不覆写 `readTiming`，`ab_core.assertPairingAllowed` 生效；`dsh-cluster` 预检支持同引擎镜像 `A@A`（`048eace`） |
| 归属自检 | 集群同链路 40 对通过（complement + `flagLog` 探针）；`ab_worker` 门禁链通过 |
| 全量门禁 | `check_experiments` 0、`check_determinism` 12/12、`node --test v3.test.js arena_core.test.js` 36/36、`npm test` 全绿 |
| 完整性 | 50 段（`shard.done`）覆盖 `[0,400)` 0 缺口 0 重叠、err=0、7 节点（华硕离线） |

## 4. 正式 A/B 口径

- 集群任务 `20261229-202137-027064cf`（bundle `49391ec477be`，耗时 2179.5s，`task.end` 2026-12-29T12:58:20Z），7 节点。
- 命令：`DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=149.30.242.156 GD_V3_L0_POST=1 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 5 --engine v3@v3 --flag GD_V3_L0_POST --on 1 --chunk 8 --shard-timeout 1800000`

## 5. 解读与建议

49.25%（CI 覆盖 50%）说明在 `v3@v3` 同档镜像下，C1 的三道 L0 后处理相对原始 RL 输出**没有可检出的净胜率收益**；它可能修复了若干具体失误（20 对差分 11 局动作不同），但同时引入了等效的负向干扰，两者抵消。P0/P1/P2 的行为价值仍需以「具体失误修复率」而非「对战胜率」衡量。

建议：① 若以胜率为唯一 KPI，可考虑把 `GD_V3_L0_POST` 默认回退为 0（需用户确认后再改生产）；② 若要保留 C1，应拆开 P0/P1/P2 单独做 ON/OFF 归因后再决定；③ 当前生产不动，留本报告作证据。
