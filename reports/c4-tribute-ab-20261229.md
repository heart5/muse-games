# C4 · v3 还贡复用共享策略 400 对镜像 A/B 结果（2026-12-29）

> **【评估无效 · 死开关 / 两臂同配置】** 本轮 399:401「中性」结论**无评估效力**，不得作为 C4 棋力判断依据。根因：`games/guandan/engines/v3.js` 把 `resolveV3TributeReuse()` 定格在模块加载常量 `V3_TRIBUTE_REUSE`，`tools/arena_core.mjs` 贡还阶段未调 `setFlag(seat)`，且 `tools/ab_collide.mjs` 硬覆写 `readTiming='per-decision'` 绕过 H6 防线；于是 ON/OFF 在贡还节点实际同配置。以下原始数字**仅保留作反例证据**，历史事实不删除。修复与重测方案见 `reports/c4-tribute-reuse-plan-20261229.md` §4（改为 `per-decision` + `selfcheck` + `v3@v3`，先 20~40 对动作差分再按功效估样本量）。

- 实验（旧口径，评估无效）：`GD_V3_TRIBUTE_REUSE=1` vs `0`（默认关，当时误标 `readTiming=module-load`），`v3@v2`，tier5，固定种子镜像 400 对 / 800 局。
- 集群：`dsh-cluster --task ab`，首跑任务 `20261229-022823-d93579fb`（368/400 对，4 段因节点机会耗尽放弃），经两次 `--resume` 补齐 32 对（第二段 `20261229-042142-d7f582e1` 补 24 对，第三段 `20261229-044232-969a2dd0` 补 8 对；其中一次 HCX 分片挂起，按 PID 文件清理后排除 HCX 续跑）。
- 账本合并审计：50 段（`shard.done`），覆盖 `[0,400)` 全部 400 对，**0 缺口、0 重叠、err=0**。
- 结果：ON **399 : 401** OFF = **49.9%**，Wilson CI95 **[46.42%, 53.33%]**，z=-0.07（对 50%）。
- 原判定（**已作废，评估无效**）：「中性。未达预注册正向门槛（≥53% 且 CI 下界 >50%），不采纳默认开，维持 `GD_V3_TRIBUTE_REUSE=0`；生产不部署。」—— 该数字由死开关/两臂同配置产生，不能说明棋力中性。
- 现行判定：**评估无效、待重测**；维持 `GD_V3_TRIBUTE_REUSE=0`，生产不部署。C4 的口径统一价值（复用 v2 `chooseReturn` 三原则/双模式）已由实现与还贡切片烟测（92/92 命中共享策略、0 违规）验证；棋力收益须按 `reports/c4-tribute-reuse-plan-20261229.md` 重测。
- 关联：代码 `games/guandan/engines/v3.js`、计划 `reports/c4-tribute-reuse-plan-20261229.md`、账本 `dsh.experiments.json` 条目 `v3-tribute-reuse`、权威清单 43 flag。
