# P1 · `GD_V3_STEAL_PARTNER_SUPPRESS` 非炸压活跃队友抑制 A/B 计划（2027-01-03）

## 1. 背景与实证

`reports/realgame-audit-20270103.md` 对新近真人对局 m147–164（18 场 / 1098 AI 决策）只读复盘发现：C1 P1 只拦「炸弹压队友」，**非炸弹（单张/对子/三带对等）压活跃队友** 仍出现 **15 例 = 1.37%**（含炸弹 3 例，较 12-29 段 0.61% 上升）；典型如 m148 s41、m150 s49（joker 压队友 A）、m160 s51。这是当前最大可做的失误块。

## 2. 实现（muse-games `6ca767e`，默认关、未部署生产）

- 新 flag `GD_V3_STEAL_PARTNER_SUPPRESS`，`readTiming=per-decision`，默认 `'0'`，`=1` 生效（`resolveV3StealPartnerSuppress()` 实时读 `process.env`）。
- `games/guandan/engines/v3.js:postprocessL0()` 在 P2/P3 之后加分支：**非领出、非炸弹跟牌、非一把走完、队友领出且仍活跃（队友剩牌>0）、对手未临门（`oppMin>2`）** → 改为 pass，标 `v3L0Post:'yield-partner-nonbomb'`；其余条件逐字节等价旧路径。不碰 RL 模型与 HCX Rust、零时钟、不内联牌力字面量。
- 账本 `v3-steal-partner-suppress` active；权威清单 45 flag；账本 50 条（39 active + 11 retired）；集群 `envPassthrough` 与 `experiments.active` 自检摘要（`minPairs=40, probe=true, timeoutMs=1800000`）、治理表同步。
- 单测 4 项（flag 解析、主路径 ON 改 pass + OFF 逐字节、per-decision 同进程翻转、护栏：队友已走完 / 对手临门 / 炸弹走 C1-P1 / 一把走完）；`npm test` **355/355**、`check_experiments` 0（50 条/45 flag）、`check_determinism` **12/12**。
- 真实回放切片（`/tmp/p1_slice.mjs`，从 `/tmp/prod_guandan_snapshot_0103.json` 重建）：7 个满足条件的非炸压队友候选，`GD_V3_STEAL_PARTNER_SUPPRESS=1` 相对 `=0` **7/7 改变为 pass**（m148:41、m150:49、m153:31、m157:4、m160:7、m160:51、m162:7）。

## 3. 预注册 A/B 口径与判定门槛

| 项 | 值 |
|---|---|
| 账本 key / flag | `v3-steal-partner-suppress` / `GD_V3_STEAL_PARTNER_SUPPRESS` |
| 引擎 / 配对 / 档位 | `v3@v3` / mirror-seed（per-decision 按座位切 env）/ tier5 |
| 样本 | 400 对 / 800 局，50 段覆盖 `[0,400)`，0 缺口 0 重叠 err=0 |
| 自检 | HCX 同 bundle `93fd848cd6d8` 同链路 40 对归属自检（本地 proot 隧道过慢，沿用 0103 口径），正式跑加 `--no-selfcheck` |
| 命令 | `DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=127.0.0.1 GD_DECIDE_PORT=17101 GD_V3_STEAL_PARTNER_SUPPRESS=1 GD_V3_TRIBUTE_REUSE=1 GD_V3_L0_POST=1 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 5 --engine v3@v3 --flag GD_V3_STEAL_PARTNER_SUPPRESS --on 1 --chunk 8 --shard-timeout 1800000 --no-selfcheck` |
| 采纳门槛 | ON 胜率 ≥53% 且 Wilson CI95 下界 >50% 才改默认开并部署生产；中性/负向维持默认关、不清理分支（留证据） |

## 4. 风险

- 非炸压队友可能是「主动接牌权/顶对手」的合理选择；一刀切让权可能让队友被对手压或错过自己带队机会（护栏已排除 oppMin≤2 与炸弹）。
- 触发率 1.37%（15/1098），≤3pp 效应需 ≥1000 对量级才能检出；400 对只作方向性裁判，不显著不夸大结论。
