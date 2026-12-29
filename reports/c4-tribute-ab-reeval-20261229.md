# C4 · 真贡还链路 400 对镜像 A/B 重测结果（2026-12-29）

## 1. 结论

**中性，维持 `GD_V3_TRIBUTE_REUSE=0`、不部署生产。** 本次为**有效评估**：400 对 / 800 局固定种子镜像（`v3@v3`，tier5，每对含 seeding 局产生 `lastResult` → 主局真进 `PHASE.TRIBUTE`），ON **412 : 388** OFF = **51.5%**，Wilson CI95 **[48.04%, 54.95%]**，err=0，未达预注册正向门槛（≥53% 且 CI 下界 >50%）。

## 2. 旧评估为何作废（三层根因）

旧 399:401 / 49.9%「中性」结论见 `reports/c4-tribute-ab-20261229.md`，**评估无效**：

1. `v3.js` 把 `GD_V3_TRIBUTE_REUSE` 定格在模块级常量，`ab` 任务按座位写 env 无效；`ab_collide.mjs` 曾硬覆写 `readTiming='per-decision'` 绕过 `ab_core` H6 防线，且 `--no-selfcheck`。
2. `arena_core.runGame` 调 `createGame` 不传 `lastResult`，离线对打台 `game.phase` 恒 `playing`、`tributeTask` 恒 null —— 400 对里 **0 次进贡/还贡决策**（生产 `platform/lobby.js:309-314` 传 `lastResult`，真对局 102 局 110 次进贡/110 次还贡）。
3. 旧用 `v3@v2`，v2 本身一直用同一套还贡策略，又混入 v3 对 v2 的强强度差。

## 3. 修复与门禁证据

| 项 | 证据 |
|---|---|
| 读取时机 | `games/guandan/engines/v3.js` 移除模块级常量，`decideTribute()` / `decide()` TRIBUTE 分支每次实时 `resolveV3TributeReuse()`；账本 `readTiming=per-decision` |
| 真贡还链路 | `tools/arena_core.mjs` 增 `opts.withTribute`（默认 `{}` 逐字节等价旧路径）；账本 `tributePhase=true` 驱动 `ab_collide` 自动走 seeding → `createGame(lastResult)` → `PHASE.TRIBUTE`；贡还阶段 `setFlag(seat)` 按座位切 env |
| H6 防线 | `tools/ab_collide.mjs` 移除 `readTiming` 硬覆写，`ab_core.assertPairingAllowed` 生效；引擎-声明预检支持同引擎镜像 `A@A`（dsh-cluster `048eace`） |
| 归属自检 | 集群同链路 40 对（80 对镜像）通过：ON恒偶 52.5% (21:19)、ON恒奇 50.0% (20:20)、互补和 102.5%、探针 1729/1691 条 |
| 非死开关差分 | 10 对逐还贡动作差分：12 次进贡 / 12 次还贡，9 对还贡选牌不同（11 个差异事件），err=0 |
| 空对照/单测 | `check_experiments` 0（48 条/43 flag）、`check_determinism` 12/12、`node --test v3.test.js arena_core.test.js` 35/35、`npm test` 全绿 |
| 完整性 | 50 段（`shard.done`）覆盖 `[0,400)` 0 缺口 0 重叠、err=0、7 节点参与（华硕离线） |

## 4. 正式 A/B 口径

- 集群任务 `20261229-192333-d45a341a`，bundle `94e6903580b7`，耗时 1919.1s。
- 命令：`DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=149.30.242.156 GD_V3_TRIBUTE_REUSE=1 GD_V3_L0_POST=1 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 5 --engine v3@v3 --flag GD_V3_TRIBUTE_REUSE --on 1 --chunk 8 --shard-timeout 1800000`
- 归属探针：自检 complementCheck 通过；正式 400 对镜像按 seat 切 env，ON/OFF 在还贡节点真实两臂。

## 5. 判定与后续

51.5% 落在中性带内（CI 覆盖 50%），与 40 对自检 51.25%、10 对差分净零一致：共享还贡策略相对内置最小合规牌没有可检出的棋力收益。按治理保持默认关、不清理分支（留负/中性证据）、生产不部署。若未来要检出 ≤3pp 效应，需 ≥1000 对量级；当前 ROI 不足以投入。
