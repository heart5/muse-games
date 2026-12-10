# v2「谋定」知识模块 · 决策主干缺口表（只读盘点）

- 日期：2026-12-10；代理：v2 能力盘点子代理；任务来源：`docs/ai-optimization-1210.md`
- 范围：`games/guandan/engines/v2/{situ,compo,role,mlbel,featB35,trib}.js`、`games/guandan/tribute.js`、`games/guandan/endgame.js` 中与 v2 相关部分；入口 `games/guandan/engines/v2.js`；契约 `games/guandan/L0_CONTRACT.json`、开关账本 `dsh.experiments.json`；治理 `docs/guandan-l0-governance.md`
- 约束：全程只读，未改任何代码/数据/docs/契约。不确定处标「**需确认**」。行号均为当前工作树（已核对契约 SHA，见 §4.1）。
- 与已有报告的分工：`reports/v2-decision-map-1210.md` 已给出 v2 决策链与错牌落点、`reports/ai-survey-1210.md` 已给出数据可行性；本报告不重复，专做**逐模块能力盘点 + 阶段×引擎缺口 + 施工地图**。

---

## 核心命题与一句话结论

用户的命题：L0 共享基础设施（牌力/规则/识别等）保持共享，两个引擎依托同一底座分方向各自优化。当前 v2 的 COMPO/ROLE/MLBEL 默认全关（`v2.js:28,36`），领出/跟牌/残局几乎全部由 `tier2Decide`（`ai.js`）乃至 tier4/5 的 MCTS（`ai_mcts.js`）决定——**v2 的决策主干实际寄生在 v1 搜索内核上**。

盘点结论：v2 现有的 6 个模块中，**真正参与决策的只有 3 个可选层（compo/role/mlbel，全默认关）+ 1 个残局求解器（借用 L0 endgame.js）+ 1 个上移的贡还策略（借用 L0 tribute.js）**；`situ.js`（态势层）是**完全未被决策路径调用的死代码**（仅 `v2.js:18` import、`v2.js:147` 调试口导出），`trib.js` 是纯转调 shim，`featB35.js` 只是 mlbel 的特征算子。用户抱怨的两类错（空放炸弹、残局不顶牌）**在 v2 自有模块里都没有对应的知识层**——这两类能力的责任目前 100% 落在 v1 的 `ai.js`/`ai_mcts.js`/`endgame.js` 里。

---

## 1. 逐模块能力盘点（输入 / 输出 / 依赖 / 默认开关 / 调用者 / 边界）

### 1.1 situ.js — 态势层（**死代码，未被决策调用**）

| 项 | 结论 | 证据 |
|---|---|---|
| 输入 | `game`, `seat` | `situ.js:22` |
| 输出 | 结构化对象：`phase`(opening/midgame/endgame)、`handsDiff`(我队-对手手数差)、`minAll/minOpp`、`reported`(报牌)、`tributeWindow`、`teamDone`、`isLead` 等共 18 字段 | `situ.js:44-77` |
| 依赖 | `estimateHands`(`ai.js:6` 导入)、`naturalValue`(`rules.js:7` 导入；**导入未使用**，见下) | `situ.js:6-7` |
| 默认开关 | 无（无 `process.env` 分支） | 全文 `situ.js` |
| 被谁调用 | **仅** `v2.js:18` import + `v2.js:147` 的 `situ()` 调试口对外导出；`role.js:20` 只导入了 `partnerOf`。全仓 grep 无任何决策路径调用 `readSitu`/`.situ(` | `grep readSitu/situ(`：仅 `v2.js:18,147`、`situ.js:22`、`role.js:20` |
| 能力边界 | ① 阶段判定只按 `minAll<=8`→残局、`plays>=8`→中局（`situ.js:44-47`），与 v2 残局短路的 `hand.length<=8`（`v2.js:82`）口径**不一致**；② 只做确定性读数，文件头自述「不猜牌、不用 belief，P2 接 belief、P3 扩展炸弹时机」均未实现（`situ.js:3-4`）；③ `naturalValue` 导入未使用（`situ.js:7`）——牌力读数实际走 `estimateHands`；④ 无对手画像、无顶牌/炸弹时机字段。**这块正好是 v2 独立最该长出「炸弹时机」「顶牌压力」知识的地方，目前是空壳。** | `situ.js:3-4,44-47,65-77` |

### 1.2 compo.js — 组牌规划层（领出改选，默认关）

| 项 | 结论 | 证据 |
|---|---|---|
| 输入 | `scoreLeads(game,seat,plays)`：`plays={cards,info}[]`；`pickLead` 取排序第一 | `compo.js:41,106-109` |
| 输出 | 带 `score` 的候选数组 / 单个首选 `{cards,info,score}`；纯函数不改入参 | `compo.js:40,101-102,105-109` |
| 依赖 | `isWild`, `naturalValue`(`rules.js:11`)；候选来自 `enumeratePlays`(`ai.js`，由 `v2.js:116` 提供) | `compo.js:11`；`v2.js:116` |
| 默认开关 | `GD_V2_C1~C4` 代码默认开（`!=='0'`，逐决策读）；但总开关 `GD_V2_COMPO` 默认关（`v2.js:28`）⇒ **生产不生效** | `compo.js:43-48`；`v2.js:28,37-41` |
| 被谁调用 | 仅 `v2.js:19` import、`v2.js:115-118`：且仅当 `layerOn('compo') && !prevInfo && hand.length>0`（领出场景） | `v2.js:115-118` |
| 能力边界 | ① **只管领出，跟牌不干预**（文件头 `compo.js:9`）；② 四条心法 C1 死牌先甩 / C2 对子先行 / C3 大牌力后置 / C4 留火余地，全是手写打分（`compo.js:60-99`）；③ 炸弹只在 C3 扣 8 分（`compo.js:63`），**无「该不该炸」判断**；④ 残局反而 `handCount<=10` 时鼓励多出（`compo.js:99`）；⑤ 1000 对消融证明 COMPO 稳定负贡献 -8~-9 点（`v2.js:25-27`，`docs/guanlan-03-axes.md:21-22`）⇒ 不是可依赖的主干，是待重设计的负资产。 | `compo.js:9,60-64,95-99`；`v2.js:25-27` |

### 1.3 role.js — 角色分工层（跟牌让权，默认关）

| 项 | 结论 | 证据 |
|---|---|---|
| 输入 | `judgeRole(game,seat)`→`{role:'attacker'|'supporter'|'dual',reason}`；`shouldPassToPartner(game,seat,role,prevInfo)`→bool | `role.js:22-26,40-48` |
| 输出 | 让权建议（true→v2 直接 `{action:'pass'}`） | `v2.js:97-101` |
| 依赖 | `estimateHands`(`ai.js:19`)、`partnerOf`(`situ.js:20`) | `role.js:19-20` |
| 默认开关 | `GD_V2_ROLE` 默认关（`v2.js:28`）；`GD_V2_ROLE_NARROW` 默认关（`role.js:60`）——生产均不生效 | `v2.js:28`；`role.js:60-62` |
| 被谁调用 | 仅 `v2.js:20` import、`v2.js:97-102`：仅在 `layerOn('role') && prevInfo && prevSeat===partner`（队友领出）触发 | `v2.js:96-102` |
| 能力边界 | ① **只对「队友领出」让权**，不处理对手领出下的顶牌（`role.js:49-52`）；② 判定依据只有 `estimateHands` 手数差 + 残局≤10 抢主攻（`role.js:31-37`），不含「队友是否持最大牌/下家是否快走完」；③ 原版对重牌型也一律过，`GD_V2_ROLE_NARROW=1` 才收窄到单/对（`role.js:57-68`）——**默认关时重牌型也过，正是「不顶牌」的显式来源之一**（报告 v2-decision-map §1.2 R1）；④ 消融结论 ROLE 中性（`v2.js:25-27`）。**R2「主攻小单张后助攻大牌封顶防对手 cheap 跟」在 `role.js:15-18` 明确写了但「P2 先不做」——这恰恰是「残局不顶牌」最需要的知识，缺口在此。** | `role.js:31-37,49-68,15-18`；`v2.js:25-27` |

### 1.4 mlbel.js — ML 信念跟牌层（默认关）

| 项 | 结论 | 证据 |
|---|---|---|
| 输入 | `mlFollow(game,seat,tier,t2)`，`t2` 是 tier2 的结论（pass 或 `{cards}`）；内部构造 `rowLikeFrom`（35 维） | `mlbel.js:61,38-53` |
| 输出 | `null`（不干预）或 `{action:'play',cards,reason}`；只做「A 贵跟牌→便宜同型」「B pass→便宜跟牌」两个维度 | `mlbel.js:55-60,89-103` |
| 依赖 | `featB35.js`、`ai.js:enumeratePlays`、`identify.js:canBeat`、`data/bline_model_mlp.json`（存在，21KB，`mlbel.js:20`） | `mlbel.js:10-20`；`ls data/bline_model_mlp.json` |
| 默认开关 | `GD_V2_MLBEL` 默认 0（代码 `==='1'` 才开，`mlbel.js:62`；账本 default=0，`dsh.experiments.json:171-173`）；`GD_V2_MLBEL_PMIN` 默认 0.3（`mlbel.js:65`）⇒ 生产不生效 | `mlbel.js:62,65`；`dsh.experiments.json:196-199` |
| 被谁调用 | 仅 `v2.js:21` import、`v2.js:107-112`：先算 `t2=tier2Decide(...)`，再喂给 `mlFollow`——**它依赖 v1 底座先出结论再修正，本身不能独立出牌** | `v2.js:104-112` |
| 能力边界 | ① 只在跟牌（有 prevInfo 且非队友/自己）生效，残局 `hand.length<=8` 直接跳过（`mlbel.js:69-71`）——**残局顶牌它管不到**；② **显式排除炸弹候选**（`isBombT`，`mlbel.js:75,85`），不主动出炸弹也判不了「空放炸弹」；③ 模型输出是「对手压得住」概率，安全的定义是「两家都压不住」（`mlbel.js:78-83`）——这个语义其实**接近「顶牌时机」**：若我有大牌而对手压不住，正该顶。但现有 A 路却在「安全」时把贵跟牌**降级为便宜牌**（`mlbel.js:95-102`），方向恰好与「顶牌」相反，报告 v2-decision-map §3.3 已指出这是「出小牌让下家过」的嫌疑源；④ 离线 84.8%/在线 79.9%，vs 信念 +10.8（`mlbel.js:8`），是 v2 唯一有真实数据支撑的知识层。 | `mlbel.js:69-71,75,78-83,95-102`；`v2.js:104-112` |

### 1.5 featB35.js — B 线 35 维特征算子（**非决策层，是 mlbel 的零件**）

| 项 | 结论 | 证据 |
|---|---|---|
| 输入 | `featB35(r,oppLen,otherOppLen)`，`r` 为 rowLike（prevPlay/hand/played/partnerHand/opponentsHands…） | `featB35.js:30`；`mlbel.js:38-53` |
| 输出 | 35 维归一化数组（牌力/手数/牌型 one-hot/外部更大牌统计等） | `featB35.js:45-56` |
| 依赖 | `rules.js:buildDeck`、`evaluation.js:powerOf`（`featB35.js:5-6,27`）——**牌力口径统一走 L0，符合铁律 12** | — |
| 默认开关 | 无；但被 mlbel 间接调用，mlbel 默认关 ⇒ 生产不生效 | — |
| 被谁调用 | `mlbel.js:13,31`（在线）；训练侧 `bline_train_mlp.mjs` / `bline_train_b17v2.mjs` / `bline_fairbench.mjs`（`featB35.js:2`） | `featB35.js:1-4` |
| 能力边界 | ① 纯算子，无决策语义；② **与工具侧存在第二份拷贝**（文件头 `featB35.js:3-4` 自述「两份拷贝，改特征必须两处同步 + `_feat_consistency_check.mjs` 验证」）——本次 find 只在本仓找到 `games/.../v2/featB35.js` 一份，另一份在 tools/集群侧，**需确认**具体路径与同步状态；③ 注释里的 `RANKS13` 含重复 `'J'`（`featB35.js:20` 数组 `[...ORDER,'J']` 且 ORDER 已含 J），`powerOf` 是旧量纲兼容别名、缺 15.5 档（`featB35.js:26-27`）——特征口径本身有历史包袱，不宜作为新知识的底座。 | `featB35.js:2-4,19-27,45-56` |

### 1.6 trib.js — 贡还转调 shim（无自身能力）

| 项 | 结论 | 证据 |
|---|---|---|
| 输入/输出 | 纯 `export {...} from '../../tribute.js'`，转出 7 个函数 | `trib.js:5-8` |
| 依赖 | L0 `tribute.js` | `trib.js:4,8` |
| 默认开关 | 无；v2 贡还**永远用策略**（`useStrategy=true`，`v2.js:70,135`；`tribute.js:193`） | `v2.js:70,134-139`；`tribute.js:197-205` |
| 被谁调用 | `v2.js` 实际不 import trib.js，而是直接 import `tribute.js:decideTributeFor`（`v2.js:17`）；trib.js 仅为旧 import 兼容保留 | `v2.js:17,132-139`；`trib.js:1-4` |
| 能力边界 | 零自身逻辑，**已完全上移 L0**（2026-12-07，`tribute.js:1,12-13`）。贡还是 v2 与 v1 共享的能力，不构成差异化主干。 | — |

### 1.7 借用的 L0 模块（与 v2 相关部分）

| 模块 | v2 用法 | 关键边界 | 证据 |
|---|---|---|---|
| `tribute.js`（P-2） | `decideTributeFor(game,seat,true)`；`v2.js:70,135` | 进贡无选择权（强制最大牌）；还贡走三原则双模式，同队「投桃报李」、对手「拆桥断后」（`tribute.js:152-167`）。全部纯函数、不内联牌力字面量、不读时钟/不碰 RNG（`tribute.js:7-10`）——合规样板 | `tribute.js:63-93,136-188,197-205`；`v2.js:68-75,132-139` |
| `endgame.js`（P-1） | `solveEndgame`（默认）/`solveEndgame2`（`GD_V2_EG2=1`）；`v2.js:83-89` | ① **目标函数只优化「我最快几手出完」**（`endgame.js:6-10`），无顶牌/护家项；② 前提我≤8、其余≤12（L77-79），窄门 `totalHands<=3`（L31,120），否则 null 回落；③ `endgame.js:257-258` 明写 solveEndgame2「阶段 A 实测负收益，已从 decide() 摘除，保留作对照」，v2.js 仍留 GD_V2_EG2 入口（默认 0）；④ 无炸弹成本（`minHands` 把炸弹当普通一手，L56-68）；⑤ `others` 过滤已走完座位只在 EG2（L262），默认 solveEndgame 不过滤（L78）。 | `endgame.js:6-10,31,56-68,74-129,257-293`；`v2.js:77-91` |

### 1.8 模块盘点小结（能力矩阵）

| 模块 | 决策自主性 | 参与生产决策 | 覆盖阶段 | 与两类错的关系 |
|---|---|---|---|---|
| situ | 无（只读） | ❌ 死代码 | — | 本应承载时机态势，空壳 |
| compo | 半（领出改选） | ❌ 默认关 | 领出 | 炸弹仅扣 8 分；负资产 |
| role | 半（让权 pass） | ❌ 默认关 | 跟牌（队友领出） | R1 让权 ≈ 不顶牌；R2 未实现 |
| mlbel | 半（依赖 tier2 结论修正） | ❌ 默认关 | 跟牌（非残局） | 有「对手压不住」信号但未用于顶牌；排除炸弹 |
| featB35 | 无（算子） | ❌ 随 mlbel | 跟牌特征 | 数据底座，口径有包袱 |
| trib | 无（shim） | ✅ 经 L0 | 贡还 | 与两类错无关 |
| endgame（借） | 完整求解 | ✅ | 残局≤8 | 只优化自身手数 → 不顶牌；无炸弹成本 |

---

## 2. 决策阶段 × 引擎对照表（一手决策拆分）

> v1 内核事实（来自 `reports/v2-decision-map-1210.md` §1.3/§2/§3）：`ai.js CFG` tier1 naive / tier2 `bombFloor=0.80,bombGuard=true,blockAt=0,endgame=false` / tier3 `blockAt=3` / **tier4/5 `mcts:true`**（`ai.js:34-45`）。生产 `aiTier` 默认 4（`platform/lobby.js:78,82`），tier4/5 在 `ai.js:435-455` 先走 MCTS 并直接 return，**到不了** `ai.js:491-502` 的漏压硬规则和 `ai.js:690-737` 的炸弹守卫。v2 回落时 `tier` 原样透传（`v2.js:124`）⇒ 生产 v2 实际也走 MCTS。

| 阶段 | v1 用什么 | v2 现在用什么 | v2 缺什么知识模块 |
|---|---|---|---|
| **领出** | tier2 启发式候选排序（`ai.js`）；tier4/5 走 MCTS 种子（`ai_mcts.js:262-274` `pickFastestLead` 拆最便宜单牌） | **回落 `tier2Decide`（`v2.js:124`）**；`GD_V2_COMPO=1` 时用 `pickLead`（`v2.js:115-118`，默认关且负贡献） | 真正自主的领出规划知识（COMPO 现版被证负收益，需重设计）；领出时的「留炸/留控」时机判断 |
| **跟牌（常规）** | tier2 打分 + 炸弹守卫/概率拦截（`ai.js:594-610,690-700,725-737`）；tier3+ 漏压硬规则（`ai.js:491-502`）；tier4/5 MCTS（`evalPass` 可能高价，`ai_mcts.js:663-679`） | **回落 `tier2Decide`**；`GD_V2_ROLE=1` 队友领出让权（`v2.js:97-102`）；`GD_V2_MLBEL=1` 修正（`v2.js:107-112`）——**全默认关** | 自主的跟牌决策知识：顶牌压力（下家/对手快走完时用最小能压牌顶住）、"队友是否持最大牌"保护（`shouldYieldToPartner` 漏传参，`ai.js:511`）、ROLE 的 R2 封顶（`role.js:15-18` 未实现） |
| **残局（≤8 张）** | `endgame.js solveEndgame`（`ai.js:416-420` 仅 tier4/5 短路）；tier2 无残局精确解 | 借用 `solveEndgame`（`v2.js:80-90`），`eg.score>=2` 才采纳且 `totalHands<=3`，否则回落 | **残局目标函数不含顶牌/护家/炸弹成本**（`endgame.js:6-10,56-68`）；`solveEndgame2` 已判负收益不能直接用。缺 v2 自有的「残局顶牌策略」知识层 |
| **贡还** | 默认最大/最小牌（`GD_V1_TRIBUTE=0`，`v1.js:52`） | L0 `tribute.js` 三原则双模式（**v2 唯一 100% 自有的完整环节**，虽在 L0） | 无缺口（共享基础设施，符合用户命题）；如需差异化可在 L0 之上加 v2 专属策略开关，但非本轮重点 |
| **炸弹时机** | tier2 概率拦截 `rnd()<bombFloor`（20% 放行，`ai.js:725-737`）+ 守卫（`ai.js:690-700`）；MCTS payoff 无炸弹惩罚（`ai_mcts.js:417-445`）；`GD_BOMB_TIMING` 已退役 | **无 v2 自有炸弹知识**：回落继承 v1 全部问题；compo 仅 -8 分、mlbel 显式排除炸弹 | **tempo.js（炸弹时机）**：判「对家已走完/队友领先且安全/自己可一把走完」→ 禁止空放；需要队友/对手手数 + 报牌 + 是否领出态势（`situ.js` 的现成字段可喂） |
| **队友保护（横切）** | `shouldYieldToPartner`（`ai.js:761-809`），但主入口漏传 `playCards`（`ai.js:511`、`ai_mcts.js:562`）⇒ P0/P1 失效 | 继承 v1 缺陷；ROLE R1 只处理「队友领出」且默认关 | v2 自有的队友保护知识（结合 `situ.js` 的 `teamDone`/`minOpp`），独立于易漏传的 v1 函数 |

**一句话对照**：v2 的「贡还」是唯一完全自主环节；其余四阶段（领出/跟牌/残局/炸弹）全部依赖 `tier2Decide` + `endgame.js`，而这两个都是 v1/v2 共用的 L0/P-1 底座。v2 距离「独立知识引擎」的差距 = **缺领出/跟牌/残局顶牌/炸弹时机这四块自有知识**。

---

## 3. 缺口优先级排序（针对两类用户抱怨）

### 优先级 P0：新增 `tempo.js`（炸弹/时机知识层）—— 直击「空放炸弹」

- **为什么最该先补**：空放炸弹的两条直接成因都在回落内核里——tier2 的 `bombFloor=0.80` 概率拦截留 20% 放行口（`ai.js:725-737`）、MCTS payoff 无炸弹惩罚（`ai_mcts.js:417-445`），且 `shouldYieldToPartner` 漏传 `playCards` 让「绝不炸队友」P1 分支失效（`ai.js:511`，报告 v2-decision-map §2.3）。这些都在 P-1 受保护文件里，改它们要 A/B + 双端门禁 + 契约更新，周期长、波及 v1。**新增一个不受契约保护的 v2 专属 tempo 模块，用纯知识规则在 v2 入口拦一道，是绕开 P-1 的最短路径。**
- **它能替代回落内核的哪段决策**：在 v2 的每个 `return`（`v2.js:71,74,89,100,110,118,125,129`）之前，对 `mv.cards` 做炸弹识别（`actions.js:isBombInfo` 或 `identify`，L0 共享），命中炸弹时按知识规则判「该不该炸」——正当理由仅保留：对手≤3 必拦 / 自己≤6 收口 / 一手走完获胜；「队友已走完或领先且安全」「非领出且对手无威胁」一律否决，改为最便宜的非炸弹候选或 pass（复用 `enumeratePlays`，L0 底座）。
- **需要的数据/规则支撑**：① 手数态势——`situ.js:38-40,65-71` 已提供 `minOpp/minAll/oppCounts/teamDone/isLead`，可直接喂（需先把 situ 从死代码接线）；② 队友安全——`teamDone`（`situ.js:62-63`）判队友是否已走完；③ 炸弹识别——L0 `actions.js:52-54`（P-2 共享，符合命题）；④ 阈值定档**禁止猜值**：正当理由的张数阈值可参考现有 tier2 `oppMin<=3/myCards<=6`（`ai.js:596-600`）作为初始口径，但必须标注「沿用现有口径，需 A/B 验证」，不能凭空拍数；⑤ 复现样本：`data/style-capture-prod-1210.jsonl` v2 的 121 条炸弹候选（`ai-survey-1210.md:205`）。
- **合规落点**：新文件 `games/guandan/engines/v2/tempo.js`，**不在 L0_CONTRACT 20 项内**（已核对契约全文，v2 侧仅登记 v2.js/compo/role/mlbel/featB35）；新增 `GD_V2_TEMPO` 按 §11.1 登记（见 §4.3）。

### 优先级 P0：新增 `topguard.js`（残局顶牌知识层）—— 直击「残局不顶牌」

- **为什么并列 P0**：用户的第二类抱怨在 v2 链路里**没有任何机制阻止**——tier2 `blockAt=0/endgame=false`（`ai.js:41-42`）、`topNext` 空占位（`capabilities.js:29-37`，`ai.js:69-73` 显式忽略）、残局求解器只优化自身手数（`endgame.js:6-10`）、ROLE R2「大牌封顶防对手 cheap 跟」写了但未实现（`role.js:15-18`）。改 `endgame.js`/`ai.js` 是 P-1（周期长且波及 v1），**新增不受保护的 v2 专属顶牌模块同样是最短路径**。
- **它能替代回落内核的哪段决策**：在残局短路（`v2.js:80-90`）与跟牌回落（`v2.js:124`）之后，若 `nOpp<=某阈值` 且本手是跟牌，检查「我手上有能压住 prevInfo 的牌却选了 pass / 出小牌放对手过」→ 改选**最小的能压牌**（经典顶牌口径）；对 `solveEndgame` 采纳的解（`eg.cards`）也做一次顶牌校验。这样不需要动 P-1 的求解器目标函数。
- **需要的数据/规则支撑**：① 合法压牌候选——`enumeratePlays(hand,level,prevInfo)` + `canBeat`（均在 L0，`mlbel.js:74,85` 已用同款）；② 下家/对手手数威胁——`situ.js` 的 `oppCounts/minOpp`（`situ.js:40,69`）；③ 顶牌阈值——沿用现有 `oppMin<=3`（`ai_mcts.js:566-573` 的必压口径）作为初值，标注需 A/B，不猜值；④ 复现样本：v2 残局候选 133 条（`ai-survey-1210.md:205`），判定口径见 `ai-survey-1210.md:208-212`。
- **合规落点**：新文件 `games/guandan/engines/v2/topguard.js`，不在契约内；新增 `GD_V2_TOPGUARD`。

### 优先级 P1（次选，需先复现再决定）：重设计 `compo.js` / 补 `role.js` R2

- COMPO 现版 1000 对证负贡献（`v2.js:25-27`），ROLE 中性且 R2 未实现——两者都不是「先补能立刻止血」的选项。建议 P0 两个哨兵模块灰度验证有效后，再考虑把知识下沉成 v2 自有的领出/跟牌主决策层（那时才谈得上「替代回落内核」而非「在回落上打补丁」）。
- `mlbel.js` 的「对手压不住」信号（`mlbel.js:78-83`）是现成的顶牌时机信号，但当前 A 路方向相反（安全时降级出小牌，`mlbel.js:95-102`）——**需在复现样本上确认它是否就是用户看到的「出小牌让下家过」**（报告 v2-decision-map §3.3 列此嫌疑，默认关所以需确认线上是否开了 `GD_V2_MLBEL`）。若坐实，改方向属于改 P-2 受保护文件（mlbel.js），要契约更新。

### 需要"先复现、后施工"的前置条件（重要）

两类错的样本归因未定：生产 `aiTier=4` ⇒ v2 回落实际走 MCTS（`v2.js:124`→`ai.js:435-455`），而非注释所说的 tier2 启发式（`v2.js:9,121`）。**需确认**用户观察到的错牌发生在 tier2 路径（tier≤3）还是 MCTS 路径（tier4/5），以及线上是否设了 `GD_V2_*` 开关（`dsh.experiments.json` 只是声明，不代表生产 env，`lobby.js:78,83` 默认 v1/tier4）。这决定了 P0 哨兵模块的拦截点应放在哪、以及是否真的只影响 v2。判定方法见 `reports/ai-survey-1210.md:198-229`（固定 v1 RNG + 规则层判定）。

---

## 4. 合规施工边界（新增模块 + 最小接线）

### 4.1 契约现状（已核对 `games/guandan/L0_CONTRACT.json`，20 项）

- **v2 相关的契约登记项（5 个，全 P-2）**：`engines/v2.js`（L49-53）、`engines/v2/compo.js`（L54-59）、`engines/v2/role.js`（L60-64）、`engines/v2/mlbel.js`（L65-69）、`engines/v2/featB35.js`（L44-48）。
- **不在契约内的 v2 文件**：`engines/v2/situ.js`、`engines/v2/trib.js`（契约全文无这两项）——可自由改动/新增，**但注意 situ.js 目前是死代码，改它不会自动生效**。
- **P-1（v1/v2 共用，改动波及双引擎）**：`ai.js`、`ai_mcts.js`、`belief.js`、`endgame.js`（契约 L6-26）。
- **治理要求**（`docs/guandan-l0-governance.md:15-21,41-47`）：改 P-1 要事前声明→备份→≥400 局 A/B（配对镜像/空对照/归属自检）→双端门禁→更新契约；改 P-2 要数值口径逐字等价验证 + identify 58/58（现 67/67，`L0_CONTRACT.json:42`）；新增 L0 模块须纳入契约（治理 L21）；铁律 13：受保护文件改动同步更新 SHA（`node tools/check_contract.mjs` 须 20/20，治理 L42,69）。

### 4.2 新增模块 + 最小接线建议（供 Lead 决策，本代理未执行）

| 方案 | 新增文件 | 接线改动 | 是否动契约/sha | 是否新增开关 |
|---|---|---|---|---|
| **A. 哨兵后处理（推荐先做）** | `games/guandan/engines/v2/tempo.js`、`games/guandan/engines/v2/topguard.js`（均**不在契约 20 项内**） | 纯函数 `guard(game,seat,mv,tier)→mv\|null`；在 `v2.js` 的各 `return` 前调用。**v2.js 是 P-2 契约文件，这一行改动必须更新其 sha**（契约 L52） | **v2.js 需更新 sha**；新模块本身不登记（治理 L21 仅要求「新增 L0 模块」纳入，v2 专属层是否算 L0 **需确认**——保守做法是也登记） | 是，`GD_V2_TEMPO` / `GD_V2_TOPGUARD`，默认 `'0'` 保证零行为变化（§11.1b），逐决策读 env（§11.1c） |
| **B. 把 situ.js 从死代码接活** | 无新文件 | 在 `v2.js:93` 附近 `const situ = readSitu(game,seat)`，喂给 A 方案的两个哨兵 | 仅改 `v2.js` ⇒ 更新 sha；situ.js 本身不在契约 | 无需（跟随 A 的开关） |
| **C. 完全不动 v2.js 的挂载点** | — | 试图在 `platform/ws.js:858`（非契约）拿到 `mv` 后二次校验，或经 `games/guandan/index.js`（非契约）包装 | 不动契约 | 是 |
| ⚠️ C 的代价 | — | 会让「界面亮的建议」与「实际出牌」分叉，违反 `ws.js:701-717` 的「界面亮着=托管打出」不变量（`reports/v2-decision-map-1210.md` §4.2 A1）；且调度层拿不到 `enumeratePlays` 等内核能力。**不推荐。** | — | — |

**最小接线推荐**：A + B 组合——(1) 新建 `tempo.js`/`topguard.js`；(2) `v2.js` 在残局采纳前（`v2.js:88-90`）和最终回落前（`v2.js:124-125`）各插一次后处理，并在 `v2.js:93` 启用 `readSitu`；(3) 更新 `L0_CONTRACT.json` 中 `engines/v2.js` 的 sha（`node tools/check_contract.mjs` 须 20/20，若决定把新模块也登记则 22/22）；(4) 双端（dev/prod）同一 commit-tree 元数据提交（`docs/guanlan-01-charter.md:76`）。

### 4.3 新增 `GD_V2_*` 开关的登记清单（按治理 §11.1，`docs/guandan-l0-governance.md:285-299`）

每个新开关必须在报告里登记四项 + 在 `dsh.experiments.json` 的 `experiments` 对象内照现有条目格式（参照 `v2-mlbel`，`dsh.experiments.json:169-195`）新增一条：

| 字段 | `GD_V2_TEMPO` | `GD_V2_TOPGUARD` |
|---|---|---|
| 开关全名 | `GD_V2_TEMPO` | `GD_V2_TOPGUARD` |
| 默认值 | `'0'`（关；生产行为与改动前逐字节一致，§11.1b） | `'0'`（同上） |
| 归属模块 | `games/guandan/engines/v2/tempo.js`（读）+ `engines/v2.js`（接线） | `games/guandan/engines/v2/topguard.js`（读）+ `engines/v2.js`（接线） |
| 实验目的 | 验证「空放炸弹知识拦截」能否替代 tier2 概率拦截/MCTS 无惩罚 | 验证「残局顶牌硬规则」能否补上 tier2/endgame 缺失的护家目标 |
| 账本字段 | `id/flag/default/on/owner/engine:'v2'/readTiming:'per-decision'/arms/pairing:'mirror-seed'/metric:'win-rate'/selfcheck{minPairs:80,complementBand:0.08,probe:true}/control:true/status:'active'/category:'active-research'/report/purpose` | 同左 |

- **不要复用已退役开关**：`GD_BOMB_TIMING`（45.4%/240 局负收益，`dsh.experiments.json:391-418`，代码分支已删，`ai_mcts.js:582-585` 仅注释）、`GD_EG_MAX4`（中性已退役，`dsh.experiments.json:643-669`）——治理 §11.2 明确退役后需三清理（`docs/guandan-l0-governance.md:316-323`）。
- **账本性质**：`dsh.experiments.json` 不在 L0 契约内（契约全文无此项），新增条目无需更新 sha；`$comment` 自述「唯一权威在 muse-games」（`dsh.experiments.json:2`）。
- **校验门禁**：`node tools/check_experiments.mjs`（`check_experiments.mjs:43-44` 硬编码了已登记 flag 名单）——新增 flag 需确认该工具是否要同步名单，**需确认**（只读盘点未执行工具）。

### 4.4 不做什么（守住用户命题）

- **不动 L0 共享基础设施**：牌力（`evaluation.js`）、规则/识别（`rules.js`/`identify.js`）、枚举（`ai.js:enumeratePlays`）、动作语义（`actions.js`）、贡还（`tribute.js`）保持共享，新模块只**消费**它们（符合铁律 12：数值口径唯一出口 `evaluation.js`，`docs/guandan-l0-governance.md:41`）。
- **不改 P-1 的 `ai.js`/`ai_mcts.js`/`endgame.js` 来救 v2**：那会让 v1 一起变，违背「两个引擎分开优化、分别负责」。`shouldYieldToPartner` 漏传参、`endgame` 目标函数缺顶牌项等 P-1 缺陷应作为**v1 单独优化议题**在下一轮处理（用户「先搞 v2」），本轮只在 v2 侧加哨兵隔离。
- **不复活负收益实验**：EG2（`endgame.js:257-258`）、COMPO（`v2.js:25-27`）、GD_BOMB_TIMING 均已定论，不在新主干里复用。

---

## 5. 证据索引（文件:行）

- v2 入口/开关/接线：`engines/v2.js:18-21,23-46,48-58,67-130,132-147`
- situ：`engines/v2/situ.js:3-7,22-77`（死代码证据：grep 全仓仅 `v2.js:18,147` + `role.js:20`）
- compo：`engines/v2/compo.js:9,40-109`（`v2.js:25-27,115-118`）
- role：`engines/v2/role.js:15-18,22-38,40-69`（`v2.js:97-102`）
- mlbel：`engines/v2/mlbel.js:10-35,38-53,55-105`（`v2.js:104-112`）
- featB35：`engines/v2/featB35.js:1-4,19-27,30-56`
- trib：`engines/v2/trib.js:1-8`；`tribute.js:1-13,63-93,136-205`（`v2.js:17,68-75,134-139`）
- endgame：`endgame.js:6-10,22-36,48-68,74-129,152,169-189,198-247,257-293`（`v2.js:77-91`）
- 契约：`L0_CONTRACT.json:6-26(P-1),44-69(v2 五项 P-2),105-109(tribute)`；`tools/check_contract.mjs`（治理 L47,69）
- 开关账本：`dsh.experiments.json:2,30,115-141,142-168,169-195,196-223,224-250,251-278,279-389,391-418,643-669`
- 治理：`docs/guandan-l0-governance.md:15-21,25-47,69,285-299,316-323`
- 已有报告：`reports/v2-decision-map-1210.md`（错牌落点）、`reports/ai-survey-1210.md`（数据可行性/样本数）

---

## 6. 待确认清单（禁止猜值）

1. 用户观察的错牌究竟走 tier2（tier≤3）还是 MCTS（tier4/5）路径；线上是否设了 `GD_V2_COMPO/ROLE/MLBEL/EG2` 或 `aiEngine='v2'`（DB 无 engine 列，`dsh.experiments.json` 非生产 env）。
2. `compo.js` 与工具侧 `featB35.js` 的第二份拷贝的具体路径与一致性（本仓 find 只找到一份，另一份应在集群/工具侧）。
3. 新增 v2 专属模块是否算「新增 L0 模块」而须纳入契约（治理 L21 字面只说 L0）——保守建议登记，待 Lead 定夺。
4. `tools/check_experiments.mjs:43-44` 的 flag 名单是否需随新开关同步更新。
5. 顶牌/炸弹的张数阈值：本报告只建议沿用现有口径（`oppMin<=3`、`myCards<=6`）作初值，实际值必须经固定 RNG 重放 + A/B 验证后定档，禁止拍脑袋。

（完）
