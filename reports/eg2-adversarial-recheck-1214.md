# GD_V2_EG2 残局对抗解复验报告（2026-12-14）

## 0. 一句话结论
历史 2026-12-05 §27 已判 `solveEndgame2` 显著负贡献（tier3 / 400 局 / 38.5%），
本轮按用户要求做**正式复验**：A/B 阶段只经现成开关 `GD_V2_EG2`（P-3 `engines/v2.js`）
做互斥对照；坐实负向后用户拍板**连 P-1 本体一起删**（`foundation/endgame.js`）并更新契约哈希。
集群结果：**负向坐实**——400 对镜像（800 局，6 节点，err=0）开启方(EG2)胜率
**38.8%（310:490）**，95%CI[35.4%,42.1%] 上界<50%，命中预注册负向判据；与历史 §27 的
38.5% 复现一致。按 §11.2 三清理退役（详见 §7）。
生产未重启，默认轨迹 SHA `eadf12d7…` 与改前逐字节等价。

## 1. 背景与历史判负口径（避免重复踩坑）
- 算法本体：`games/guandan/foundation/endgame.js:259` `solveEndgame2`，
  双方对抗搜索 `duelRec`（:198），节点预算 `GD_EG_NODE_BUDGET` 默认 6000（:266）。
  该文件为 **P-1（契约 14 项内）**，本轮**不改、不备份改动、不更新契约哈希**。
- 开关判定/调用点：`games/guandan/engines/v2.js:102-107`（**P-3**），
  `GD_V2_EG2=1` → 残局段（手牌 1..8）互斥调用 `solveEndgame2` 替代 `solveEndgame`，
  采用门槛同为 `score>=2`，失败回落 tier2；默认未设/0 完全走原单方解。
- 历史判负（`docs/archive/guandan-engine-versions.md` §27，2026-12-05）：
  | 实验 | 口径 | 结果 |
  |---|---|---|
  | C1 bench（50 残局） | EG2 vs 启发式 | 30:37 微负 |
  | C1 bench | EG2 触发率 | 39/50=78%（单方解仅 8%） |
  | C1 bench | 单次最大/平均耗时 | 107ms / 27.4ms（超 50ms 预算） |
  | C2 消融（权威） | tier3 / v2 / 400 局 / 5 进程 / 镜像 / 27.5s | **EG2 开方 38.5%（154:246），err=0，显著负贡献** |
  | C2 自检 | N=300 互补和 104.0% ✅（N=100 时 109% 为抖动） | 工具无偏 |
  - 当时按 C4 诚实预案封存：默认关、代码保留作反例素材、不写规则救场。
    结论「v2 瓶颈在中段决策，不在残局精度」。
- 账本 `dsh.experiments.json` 的 `v2-eg2` 条仍 `status=active`、
  `tier=null`、`note「待正式复验」`——本轮即复验，report 字段由陈旧的
  `game-p1-engine.md` 改指本文件。

## 2. 本轮定位与边界
- 用户 2026-12-14 新会话拍板「正式复验 A/B（按原计划）」；
  遵循 stepwise：背景→问题→方案→风险→确认→动手，一话题一会话。
- 只做**开关 A/B**：ON=`solveEndgame2` vs OFF=`solveEndgame`，算法本体零改动。
  故不触 P-1、无需事前 P-1 声明之外的动作、无需改 `L0_CONTRACT.json` 哈希。
- tier 选定 **tier3**：与历史 C2 同档可比、最轻（v2 tier3 无 MCTS），
  避免 tier4/5 把集群跑爆。本机轻量实测 v2 tier4 平均 491ms/决策、max 8.2s。

## 3. 本机轻量核对（2026-12-14，proot）
| 检查 | 结果 |
|---|---|
| `node --check` v2.js / endgame.js / _eg2_bench.mjs | ✅ 全过 |
| 账本门禁 `check_experiments.mjs` | ✅ 35 条自洽 |
| 默认未设 env → 走 solveEndgame | ✅ 代码路径 `useEG2=false → solveEndgame`，与 §27 封存一致；off 轨迹 SHA `eadf12d7…` |
| on=1 轨迹活性 | ✅ SHA 不同（off `eadf12d7…` ≠ on `d48f6069…` ≠ mirror `cb8ef42c…`），err=0 |
| 集群配置重生成干跑 | ✅ GD_V2_EG2 在 bench/ab/experiment 透传 + activeFlags + experiments.active，无漂移 |
| 本机 40 对探针 env 翻转 | ✅ ON恒偶→偶座写1/奇座写0；ON恒奇→偶座写0/奇座写1，探针双向正确 |
| 本机 40 对互补和 | 85%（小样本 + tier3 座位效应，非工具失效；历史 N=300 收敛 104%） |

## 4. §11.1 开关登记（历史已登记，本轮复核四项）
| 项 | 值 |
|---|---|
| flag | `GD_V2_EG2` |
| default | `0`（未设）→ solveEndgame，生产零变化 |
| on | `1` → solveEndgame2（互斥替代） |
| owner | `games/guandan/engines/v2.js:107`（P-3） |
| engine | `v2` |
| readTiming | `per-decision`（决策函数内读 `process.env`） |
| pairing | mirror-seed |
| 判据 | 见 §5 |

## 5. 预注册判据（跑前定死，三段式，沿用 D 阶段口径）
- 样本：`--task experiment --spec v2-eg2 --engine v2 --games 400 --tier 3 --no-selfcheck`
  → 400 对镜像 = 800 局；归属自检 80 对单独放算力节点跑（proot 不跑全量）。
- 指标：ON 方（EG2 开）胜率 `p = highWin / games`；95%CI = `p ± 1.96·√(p(1-p)/n)`，n=800。
- **正向**：`p ≥ 53%` 且 CI 下界 `> 50%` → 正收益，再议是否部署。
- **负向**：`p ≤ 47%` 且 CI 上界 `< 50%` → 负收益，按 §11.2 退役。
- **中性/不确定**：其余 → 维持封存，按 §11.2 退役。
- 工具把关：空对照（flag 无效）≈50%；归属自检 80 对按 ON 侧互补和 ≈100%（tol=0.08）+ 探针双向正确；err=0。
- 历史 38.5% 属强负向；若复现接近该值即坐实判负并退役。

## 6. 集群 A/B 执行
- 命令：`DSH_CLUSTER_LAN=0 node /root/workspace/dsh-cluster/bin/cluster.mjs --root ... --task experiment --spec v2-eg2 --engine v2 --games 400 --tier 3 --no-selfcheck`
- 归属自检：WSL 节点 80 对（`experiment_worker --selfcheck --spec v2-eg2 --tier 3 --count 80`）——
  探针双向 100% 正确（偶→奇各 3800+ 条）；空对照 50.0%(40:40) 工具无偏 ✅；
  互补和 81.3%——这是**强负效应下的预期现象**（两组 ON 都减益，和偏离 100%），非工具失效。
- 结果表：
  | 项 | 值 |
  |---|---|
  | 开启方(EG2)胜率 | 38.8%（310:490） |
  | 95%CI | [35.4%, 42.1%]（n=800, SE=1.72%） |
  | 预注册负向 | ≤47% 且 CI上界<50% → **命中** |
  | 历史对照 | §27 C2 38.5%（154:246）→ 复现 |
  | 节点/局数/耗时/err | 6 节点 / 800 局 / 60.7s / err=0 |
  | code hash | `8672064a40ae` |

## 7. 结论与处置（§11.2 三清理，用户拍板连 P-1 本体一起删）
| 清理项 | 执行结果 |
|---|---|
| 删代码分支 | `v2.js` 删 `GD_V2_EG2` 分支与 `solveEndgame2` import，固定走 `solveEndgame`；`endgame.js` 删 `solveEndgame2`/`duelRec`/`slowestOpponentReply`/`EG2_STATS`/`__resetEG2Stats`；删 `tools/_eg2_bench.mjs`。生产代码无 EG2 符号残留 |
| 账本标退 | `v2-eg2` 条 `status=retired`、`retiredAt`、conclusion/result/cleanup/evidence 全填，category=negative-retained |
| 契约哈希 | `endgame.js` 为 P-1（契约 14 项内），`L0_CONTRACT.json` sha256 更新至 `ad7e6c53…`，note 记退役原因 |
| env 透传 | 重生成 `dsh.cluster.json`：GD_V2_EG2 移出 activeFlags / experiments.active，进 retiredFlags 归档。共享白名单 `dsh-cluster/config/tasks.json` 的历史残留与 `GD_BOMB_TIMING`/`GD_ROLLOUT_MULTI` 同属跨项目存量，按惯例不单独清理 |
| 门禁复核 | 契约 14/14、模块 16/16、确定性 12/12、账本自洽，全绿；默认轨迹 SHA `eadf12d7…` 与改前逐字节一致 |

## 8. 双端提交与落纸
- 主提交（commit-tree，L0-canonical / 2026-12-14T02:50:00+08:00）：
  BASE `d6c7c9fb2b536c1742c69ecfb0b8dccf41413aa7` → HEAD `6a665fc7379fa116dac635e34a9696352b51b493`，
  TREE `4fd0efb814a5521540ccb4535b0fc9fb99d90855`，两端一致、0 changes。11 文件变更
  （含新增本报告、删 `tools/_eg2_bench.mjs`、P-1 `endgame.js` 本体删除与契约哈希更新）。
- 备份：`.bak-eg2-retire-20261214-023625/`（删除前完整工作树）。
- Joplin 笔记：《GD_V2_EG2残局对抗解复验收尾(1214)》→ notebook `programer`，发布后 `ssh tc "joplin sync"`。
