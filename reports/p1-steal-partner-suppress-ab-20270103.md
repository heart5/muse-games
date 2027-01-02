# P1 · `GD_V3_STEAL_PARTNER_SUPPRESS` 400 对真 ON/OFF 镜像 A/B 结果（2027-01-03）

## 1. 结论

**统计中性略负，维持 `GD_V3_STEAL_PARTNER_SUPPRESS=0` 默认关、不部署生产。** 400 对 / 800 局固定种子镜像（`v3@v3`，tier5，per-decision 按座位切 env）：ON **390 : 410** OFF = **48.8%**，Wilson CI95 **[45.30%, 52.21%]**，z=-0.71，err=0，未达预注册正向门槛（≥53% 且 CI95 下界 >50%）。

机制上分支确实生效：真实回放切片 7/7 个非炸压活跃队友候选改为 pass（m148:41、m150:49、m153:31、m157:4、m160:7、m160:51、m162:7）；单测 4 项、HCX 同 bundle 40 对归属自检（互补 95.0%、探针 1697/1713）均通过。但整体胜率没有正向收益，与「非炸压队友有时是主动顶对手/接牌权的合理选择、一刀切让权易被对手压」的风险一致。按治理保留分支与中性/负向证据，不改默认、不清理代码。

## 2. 门禁与完整性证据

| 项 | 证据 |
|---|---|
| 归属自检 | 同 bundle `93fd848cd6d8` 在 HCX 本地 7101 跑 `ab_worker.mjs --selfcheck --games 40`：ON恒偶 60.0% (24:16)、ON恒奇 35.0% (14:26)、互补和 **95.0%**（band=0.08）、探针 1697/1713 条、**SELFCHECK ✅ 通过** |
| 真实回放切片 | `/tmp/p1_slice.mjs` 从 `/tmp/prod_guandan_snapshot_0103.json`（m147–164）重建 7 个非炸压活跃队友候选：`=1` 相对 `=0` **7/7 改变为 pass** |
| 单测/门禁 | `npm test` **355/355**、`check_experiments` 0（50 条/45 flag）、`check_determinism` **12/12** |
| 集群完整性 | 任务 `ab`（`GD_V3_STEAL_PARTNER_SUPPRESS`）6 节点（本机proot、WSL(i7)、Pixel6Pro、恒创云HCX、腾讯云Win、腾讯云TC；P50Pro/华硕WSL 掉线跳过）50 段覆盖 `[0,400)` **0 缺口 0 重叠、err=0**，耗时 808.1s |
| 命令 | `DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=127.0.0.1 GD_DECIDE_PORT=17101 GD_V3_STEAL_PARTNER_SUPPRESS=1 GD_V3_TRIBUTE_REUSE=1 GD_V3_L0_POST=1 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 5 --engine v3@v3 --flag GD_V3_STEAL_PARTNER_SUPPRESS --on 1 --chunk 8 --shard-timeout 1800000 --no-selfcheck` |

## 3. 备注

- 触发率 1.37%（15/1098），≤3pp 效应 400 对下 CI 宽达 ±3.5pp，统计中性不能排除小幅正负效应；若未来想再判，需 ≥1000 对量级并考虑更精准触发条件（如仅当队友牌权属于更大牌型、或仅当自己非接牌必要性低）。
- 与 E5 同策略：分支保留在 `v3.js:postprocessL0()` P2/P3 之后，默认 `'0'` 不生效；生产 `2319a09`→`47dc729`（+ P1 代码与 docs，默认关）未触达决策路径。
