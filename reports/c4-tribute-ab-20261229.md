# C4 · v3 还贡复用共享策略 400 对镜像 A/B 结果（2026-12-29）

- 实验：`GD_V3_TRIBUTE_REUSE=1` vs `0`（默认关，`readTiming=module-load`），`v3@v2`，tier5，固定种子镜像 400 对 / 800 局。
- 集群：`dsh-cluster --task ab`，首跑任务 `20261229-022823-d93579fb`（368/400 对，4 段因节点机会耗尽放弃），经两次 `--resume` 补齐 32 对（第二段 `20261229-042142-d7f582e1` 补 24 对，第三段 `20261229-044232-969a2dd0` 补 8 对；其中一次 HCX 分片挂起，按 PID 文件清理后排除 HCX 续跑）。
- 账本合并审计：50 段（`shard.done`），覆盖 `[0,400)` 全部 400 对，**0 缺口、0 重叠、err=0**。
- 结果：ON **399 : 401** OFF = **49.9%**，Wilson CI95 **[46.42%, 53.33%]**，z=-0.07（对 50%）。
- 判定：**中性**。未达预注册正向门槛（≥53% 且 CI 下界 >50%），不采纳默认开，维持 `GD_V3_TRIBUTE_REUSE=0`；生产不部署。C4 的口径统一价值（复用 v2 `chooseReturn` 三原则/双模式）已由实现与还贡切片烟测（92/92 命中共享策略、0 违规）验证，棋力收益未证实。
- 关联：代码 `games/guandan/engines/v3.js`、计划 `reports/c4-tribute-reuse-plan-20261229.md`、账本 `dsh.experiments.json` 条目 `v3-tribute-reuse`、权威清单 43 flag。
