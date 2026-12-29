# E5 · `GD_V3_OVERBOMB_SUPPRESS` 400 对真 ON/OFF 镜像 A/B 结果（2026-12-30）

## 1. 结论

**统计中性略负，维持 `GD_V3_OVERBOMB_SUPPRESS=0` 默认关、不部署生产。** 400 对 / 800 局固定种子镜像（`v3@v3`，tier5，per-decision 按座位切 env）：ON **383 : 417** OFF = **47.9%**，Wilson CI95 **[44.43%, 51.34%]**，z = -1.20，err=0，未达预注册正向门槛（≥53% 且 CI95 下界 >50%）。

机制上 P3 分支确实生效（真实回放切片 7/39 非收官炸弹被替换为非炸，含 4 个已核实 E5 浪费案例；单测 4 项与 HCX 40 对同链路归属自检探针 1668/1714 条均通过），但整体胜率没有正向收益，与「实战触发率 0.92%、可能放弃同花顺等稳拿牌权炸弹」的风险一致。按治理保留分支与中性/负向证据，不改默认、不清理代码。

## 2. 门禁与完整性证据

| 项 | 证据 |
|---|---|
| 归属自检 | 同 bundle `25b863089b01` 在 HCX 本地 7101 跑 `ab_worker.mjs --selfcheck --games 40`：ON恒偶 65.0% (26:14)、ON恒奇 35.0% (14:26)、互补和 **100.0%**、探针 1668/1714 条、**SELFCHECK ✅ 通过** |
| 真实回放切片 | `/tmp/e5_slice.mjs` 从生产快照 39 个 post 段非收官炸弹事件中改变 **7** 个决策，含 m136 s6 / m139 s24 / m139 s68 / m140 s47 全部 4 个已核实浪费案例；其余 32 个保持不变 |
| 单测/门禁 | `v3+arena_core` 41/41、`npm test` 351/351、`check_experiments` 0（49 条/44 flag）、`check_determinism` 12/12、L0 16/16 |
| 集群完整性 | 任务 `20261230-012800-e47a5f14`（7 节点：本机proot、WSL(i7)、Pixel6Pro、恒创云HCX、腾讯云Win、腾讯云TC、P50Pro；华硕 latejoin 但未领分片）50 段覆盖 `[0,400)` **0 缺口 0 重叠、err=0**，耗时 921.4s |
| 命令 | `DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=127.0.0.1 GD_DECIDE_PORT=17101 GD_V3_OVERBOMB_SUPPRESS=1 GD_V3_TRIBUTE_REUSE=1 GD_V3_L0_POST=1 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 5 --engine v3@v3 --flag GD_V3_OVERBOMB_SUPPRESS --on 1 --chunk 8 --shard-timeout 1800000 --no-selfcheck` |

## 3. 基础设施备注（ufw 清理后的自检口径）

HCX ufw 7 条 7101 公网白名单撤销后，本机 proot 的本地归属自检只能走 17101 SSH 隧道（`/decide` 单手 600–2200ms，对比 HCX 本地 70–95ms），40 对自检在 30min 超时内无法完成，故改为在 **HCX 同 bundle、同 ab_worker→ab_collide 链路**上跑 40 对自检并通过，再对集群正式跑加 `--no-selfcheck`。正式跑各节点仍按 `nodes.json` 的 `envOverride` 走本地回环隧道，零公网 7101 依赖。

## 4. 后续

- E5 分支留作负/中性证据；不建议投入 ≥1000 对量级追 ≤3pp 效应（ROI 低）。
- 已落地 P3 生产可观测性（`88eb750`：`decision_context.meta` 增 `v3L0Post` 与 `tributeSource`、纯观测零决策变化），后续线上归因可直接读库，无需再从还牌反推。
- 下一步更有价值的优化方向仍是 E3 临门顶牌策略切片归因与 P2 队友让权扩展，均建议先基于带 P3 埋点的真人对局切片再定。
