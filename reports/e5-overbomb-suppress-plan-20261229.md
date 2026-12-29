# E5 · `GD_V3_OVERBOMB_SUPPRESS` 非收官过炸弹抑制 A/B 计划（2026-12-29）

## 1. 背景与实证

`reports/realgame-audit-20261229.md` 对生产 m110–146（2181 个 AI 决策）只读复盘发现：C4 `GD_V3_TRIBUTE_REUSE` 生产默认开后，AI 还贡送「2」从 10/11=91% 降至 0/10=0%，机制级改善明确；但 E5「有非炸可压却甩炸弹（非收官、对手未临门）」仍在 post 段出现 **6/652 = 0.92%**（m139 s24、m139 s68、m140 s47、m136 s6 等），实质是高代价抢牌权浪费炸弹资源。

真实回放切片（`/tmp/e5_slice.mjs`，从 `/tmp/prod_guandan_snapshot.json` 重建 post 段 39 个非收官炸弹事件）：`GD_V3_OVERBOMB_SUPPRESS=1` 相对 `=0` 改变 **7/39** 个决策，包含全部 4 个已核实 E5 浪费案例：

| 事件 | 局面 | OFF | ON（非炸替代） |
|---|---|---|---|
| 136:6 | level6，对手顺子 Q，oppMin=22 | 同花顺 5 炸 | K-high 顺子 `[♠9_1,♦10_1,♠J_1,♠Q_0,♦K_1]` |
| 139:24 | levelJ，对手顺子10，oppMin=16 | 5 炸 | J-high 顺子 `[♠J_1,♠Q_1,♥K_1,♥J_1,♥J_0]` |
| 139:68 | levelJ，对手对2，oppMin=13 | 7 炸 | 对 Q `[♠Q_1,♦Q_1]` |
| 140:47 | level9，对手对8，oppMin=9 | 5 炸 | 对 K `[♥K_0,♠K_0]` |

另 3 个被抑制事件：137:45、141:85、142:10。全部满足 `!isLead && cards<total && oppMin>2 && isBombPlay` 且存在 `canBeat` 的非炸替代。

## 2. 实现（muse-games `9a3a97a`，默认关、未部署生产）

- 新 flag `GD_V3_OVERBOMB_SUPPRESS`，`readTiming=per-decision`，默认 `'0'`，`=1` 生效（`resolveV3OverbombSuppress()` 实时读 `process.env`）。
- `games/guandan/engines/v3.js:postprocessL0()` 在 C1 的 P2（领出炸弹空放）之后加 P3 分支：非领出、非一把走完、`oppMin>2`、出炸弹时，若 `enumeratePlays(hand, game.level, game.lastPlay.info)` 存在 `canBeat` 的非炸替代且非一把走完，则返回非炸替代并标 `v3L0Post:'no-overbomb'`；其余条件逐字节等价旧路径。
- 账本 `v3-overbomb-suppress` active、权威清单 44 flag、集群 `envPassthrough` 与 `experiments.active` 自检摘要（`minPairs=40, probe=true, timeoutMs=1800000`）、治理表同步。
- 单测 4 项（真实抑制、=0/未设原对象返回、同进程 env 翻转 per-decision、4 条护栏：oppMin≤2 / 领出归 P2 / 一把走完 / 无非炸替代）；`v3+arena_core` 41/41、`npm test` 350/350、`check_experiments` 0（49 条/44 flag）、`check_determinism` 12/12。

## 3. 预注册 A/B 口径与判定门槛

| 项 | 值 |
|---|---|
| 账本 key / flag | `v3-overbomb-suppress` / `GD_V3_OVERBOMB_SUPPRESS` |
| 引擎 / 配对 / 档位 | `v3@v3` / mirror-seed（per-decision 按座位切 env）/ tier5 |
| 样本 | 400 对 / 800 局，50 段覆盖 `[0,400)`，0 缺口 0 重叠 err=0，8 节点 |
| 命令 | `DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=149.30.242.156 GD_V3_OVERBOMB_SUPPRESS=1 GD_V3_TRIBUTE_REUSE=1 GD_V3_L0_POST=1 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 5 --engine v3@v3 --flag GD_V3_OVERBOMB_SUPPRESS --on 1 --chunk 8 --shard-timeout 1800000` |
| 采纳门槛 | A 胜率 ≥53% 且 Wilson CI95 下界 >50% 才改默认开并部署生产；中性/负向维持默认关、不清理分支（留证据） |

## 4. 风险

- 可能放弃同花顺等「稳拿牌权」的炸弹（136:6 即同花顺 5 炸换 K-high 顺子），在对手牌力接近时反而失去控场；A/B 的 400 对镜像样本是唯一裁判。
- 触发率低（实战 0.92% 决策、约 7/39 非收官炸弹事件），≤3pp 效应需 ≥1000 对量级才能检出；本轮若中性不夸大结论。
