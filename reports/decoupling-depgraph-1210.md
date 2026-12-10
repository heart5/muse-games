# v1/v2 引擎解耦 · import 依赖图事实盘点（只读）

- 日期：2026-12-10；代理：依赖图只读分析子代理；任务来源：Lead 解耦评估。
- 范围：`games/guandan/engines/{v1.js,v2.js,v2/*.js,index.js}`、`games/guandan/{ai.js,ai_mcts.js,belief.js,endgame.js}` 及其直接依赖；证据行号均为当前工作树（与 `reports/v2-decision-map-1210.md` §4.1 核对的 SHA 一致）。
- 约束：全程只读，未改任何代码/数据/契约/docs。不确定处标「**需确认**」。
- 与已有报告分工：`v2-decision-map-1210.md` 已梳理 v2 决策链/错牌落点，`v2-capability-gap-1210.md` 已梳理模块能力缺口；本报告不重复，专做**import 边、跨引擎借用点、反向依赖、底座归类、目录重组断链清单**。

---

## 0. 一句话结论

1. **import 层面 v1/v2 之间没有直接边**：`v1.js` 只 import `ai.js`+`tribute.js`；`v2.js` 只 import `ai.js`/`endgame.js`/`game.js`/`tribute.js`/`v2/*`；两者唯一的交汇是 `engines/index.js:3-4` 的并列注册。
2. **但两者共享同一个决策内核**：`v2.js:13,108,124,129` 直接调 `ai.js` 的 `decide`（命名 `tier2Decide`）作回落；`v2.js:14,86` 调 `endgame.js` 的 `solveEndgame/2`；`v2/*.js` 又从 `ai.js` 借 `estimateHands`（situ/role）、`enumeratePlays`（mlbel）。**这是「解耦」的真正障碍：不是文件 import，而是决策能力寄生**。
3. **反向依赖为零**：`ai.js / ai_mcts.js / belief.js / endgame.js` 无一条 import 指向 `engines/*` 或任何 v1/v2 专属模块（`grep` 证据见 §3）。因此移动引擎目录**不会**使四个内核文件自身断链。
4. **真正的断链集中在引擎侧**：v2.js 的 6 条 `../` 边、v2/* 的 9 条 `../../` 边、index.js 的 2 条 `./v*.js` 边，以及 9 个工具脚本对 `engines/index.js` 的 import（见 §5）。
5. **`ai.js` 必须拆分**、`endgame.js` 可暂留共享底座但需明确边界：前者同时含客观能力（`enumeratePlays:92`、`estimateHands:221`）和 v1 决策逻辑（`CFG:34-45`、`decide:402`、`decideWithCfg:415`、`shouldYieldToPartner:761`）；后者虽被 v2 借用，但目标函数是纯客观事实（min-plays-to-empty），且 v1 自身也用它（`ai.js:13,417`）。

---

## 1. import 依赖图（有向图清单）

> 格式：`源文件:行号 → 被依赖文件`（仅列本地相对 import，Node 内置忽略；全部为 ESM `import`）。

### 1.1 引擎层

| 源文件:行号 | → 被依赖文件 |
|---|---|
| `engines/v1.js:6` | `../ai.js`（`decide as coreDecide, setRng as coreSetRng, TIERS, CFG`） |
| `engines/v1.js:7` | `../tribute.js`（`decideTributeFor`） |
| `engines/v2.js:13` | `../ai.js`（`decide as tier2Decide, setRng, enumeratePlays`） |
| `engines/v2.js:14` | `../endgame.js`（`solveEndgame, solveEndgame2`） |
| `engines/v2.js:15` | `../game.js`（`PHASE, aiTributeCard`） |
| `engines/v2.js:17` | `../tribute.js`（`decideTributeFor`） |
| `engines/v2.js:18` | `./v2/situ.js`（`readSitu`） |
| `engines/v2.js:19` | `./v2/compo.js`（`pickLead`） |
| `engines/v2.js:20` | `./v2/role.js`（`judgeRole, shouldPassToPartner`） |
| `engines/v2.js:21` | `./v2/mlbel.js`（`mlFollow`） |
| `engines/v2/situ.js:6` | `../../ai.js`（`estimateHands`） |
| `engines/v2/situ.js:7` | `../../rules.js`（`naturalValue`）— **导入未使用**，全文件仅此一处出现 |
| `engines/v2/compo.js:11` | `../../rules.js`（`isWild, naturalValue`） |
| `engines/v2/role.js:19` | `../../ai.js`（`estimateHands`） |
| `engines/v2/role.js:20` | `./situ.js`（`partnerOf`） |
| `engines/v2/mlbel.js:10-12` | Node 内置 `node:fs` / `node:url` / `node:path` |
| `engines/v2/mlbel.js:13` | `./featB35.js`（`featB35, powerOf`） |
| `engines/v2/mlbel.js:14` | `../../ai.js`（`enumeratePlays`） |
| `engines/v2/mlbel.js:15` | `../../identify.js`（`canBeat`） |
| `engines/v2/featB35.js:5` | `../../rules.js`（`buildDeck`） |
| `engines/v2/featB35.js:6` | `../../evaluation.js`（`* as evaluation`） |
| `engines/v2/trib.js:5-8` | `../../tribute.js`（re-export 7 个函数；无 import 关键字但是外部依赖边） |
| `engines/index.js:3` | `./v1.js` |
| `engines/index.js:4` | `./v2.js` |
| `engines/index.js:6` | `../capabilities.js`（`strengthToTier, resolveStyleKnobs`） |

### 1.2 四个内核文件（v1 搜索核心 / 共用底座）

| 源文件:行号 | → 被依赖文件 |
|---|---|
| `ai.js:9` | `./identify.js`（`identify, canBeat`） |
| `ai.js:10` | `./rules.js`（`RANKS, isWild, buildDeck`） |
| `ai.js:11` | `./evaluation.js`（`*`） |
| `ai.js:12` | `./ai_mcts.js`（`decideMCTS as mctsDecide`） |
| `ai.js:13` | `./endgame.js`（`solveEndgame`） |
| `ai.js:14` | `./belief.js`（`createBelief, updateBelief, probOpponentCanBeat, likelyHasBomb, makeBeliefWorld`） |
| `ai.js:15` | `./capabilities.js`（`STYLE_CFG_KNOBS`） |
| `ai_mcts.js:15` | `./ai.js`（`enumeratePlays, estimateHands, decide as heuristicDecide, decideWithCfg, setRng, shouldYieldToPartner, CFG as AI_CFG`） |
| `ai_mcts.js:16` | `./rules.js`（`buildDeck`） |
| `ai_mcts.js:17` | `./evaluation.js`（`powerOf`） |
| `ai_mcts.js:18` | `./game.js`（`play as gamePlay, PHASE`） |
| `ai_mcts.js:19` | `./value_net.js`（`loadValueModel, predictValue, recordFromGame`） |
| `belief.js:15` | `./rules.js`（`buildDeck, isWild`） |
| `belief.js:16` | `./identify.js`（`identify, canBeat`） |
| `belief.js:17` | `./evaluation.js`（`*`） |
| `endgame.js:20` | `./ai.js`（`enumeratePlays`） |

**环**：`ai.js:12 ↔ ai_mcts.js:15`、`ai.js:13 ↔ endgame.js:20`、`ai.js:14 ↔ belief.js`（belief 不直接 import ai.js，无环）— 三个双向边均在内核层内部，与引擎目录无关。

### 1.3 引擎的对外入口边（谁 import 引擎）

| 源文件:行号 | → 被依赖文件 |
|---|---|
| `games/guandan/index.js:18` | `./engines/index.js`（re-export `getEngine, listEngines, decideWith, decideWithAxes`） |
| `tools/engine_run.mjs:8`、`tools/check_style_axes.mjs:39`、`tools/_bench.mjs:2`、`tools/v2_ab_test.mjs:12`、`tools/arena_core.mjs:6`、`tools/partner_collision.mjs:8`、`tools/tribute_ab.mjs:15` | `../games/guandan/engines/index.js` |
| `tools/_feat_consistency_check.mjs:3` | `../games/guandan/engines/v2/featB35.js` |

---

## 2. 跨引擎借用点：v2 从「v1 搜索内核」借了什么

> 「客观能力」= 单一口径的事实计算（规则/枚举/手数估计），可归共享底座；「决策逻辑」= 含偏好/打分/策略的 v1 专属判断，是解耦障碍。

| # | 被借函数（定义处） | v2 借用位置（文件:行） | 性质 | 判断理由 |
|---|---|---|---|---|
| 1 | `decide`（`ai.js:402-403`）| import `v2.js:13`（别名 `tier2Decide`）；调用 `v2.js:108`（ML 层输入）、`124`（常规出牌）、`129`（兜底） | **决策逻辑（v1，最大障碍）** | `decide` → `decideWithCfg`（`ai.js:415`）：内部含 tier2 打分、炸弹概率拦截（`ai.js:725-737`）、队友保护（`ai.js:761-809`）、tier4/5 MCTS（`ai.js:435-455`）；tier 原样透传（`v2.js:124`），生产 tier4 时 v2 实际走 v1 MCTS（见 decision-map §1.3）。v2 的三层知识全部默认关时**100% 由它出牌**。 |
| 2 | `setRng`（`ai.js:23`） | import `v2.js:13`；re-export `v2.js:142`；v1 同样 `v1.js:6,34-36` | **底座（测试基础设施）** | 仅切换随机源，语义是客观可复现性；两引擎共用无污染。 |
| 3 | `enumeratePlays`（`ai.js:92`） | import `v2.js:13`；调用 `v2.js:116`（COMPO 领出候选）；`mlbel.js:14,74` | **客观能力（可归底座）** | 纯枚举全部合法出牌（`ai.js:92-219`），只依赖 `canBeat`/牌力，无策略偏好。但注意它在 v1 决策文件内，拆底座时要连 `evaluate` 依赖一起搬。 |
| 4 | `solveEndgame` / `solveEndgame2`（`endgame.js:74,259`） | import `v2.js:14`；调用 `v2.js:86`（`GD_V2_EG2` 二选一） | **客观能力为主（可归底座）**，但目标函数需 v2 定制 | `endgame.js:6-10` 明确「只优化我最快几手出完」，是事实计算而非 v1 专属偏好；v1 自己也用（`ai.js:13,417`）。但 `solveEndgame2` 已判负收益、从 decide 摘除（`endgame.js:257-258`），v2 仍保留 `GD_V2_EG2` 入口——此支线属**v2 专属决策实验**，不是客观能力。 |
| 5 | `estimateHands`（`ai.js:221`） | `situ.js:6,30-32`、`role.js:19,33-34` | **客观能力（可归底座）** | 贪心求「还剩几手才能走完」（`ai.js:221-246`），依赖 `enumeratePlays`+`evaluation.power`，无 v1 策略；situ/role 只是读取该事实做态势标注。 |
| 6 | `aiTributeCard`（`game.js`）+ `decideTributeFor`（`tribute.js`） | `v2.js:15,17,70,73,135,137`；`trib.js:5-8` | **L0 底座（已达标）** | 贡还策略已上移 L0（`tribute.js`），`v2/trib.js` 仅 shim；v1 经 `v1.js:7,52` 用同一函数。符合用户「客观规则共享」命题。 |
| 7 | `PHASE`（`game.js`） | `v2.js:15,69,80` | **L0 底座（已达标）** | 对局状态常量。 |
| 8 | `canBeat`（`identify.js`） | `mlbel.js:15,83` | **L0 底座（已达标）** | 牌型覆盖判定，唯一口径。 |
| 9 | `naturalValue`/`isWild`/`buildDeck`（`rules.js`）、`evaluation`（牌力） | `situ.js:7`（未用）、`compo.js:11`、`featB35.js:5-6` | **L0 底座（已达标）** | 规则/牌力唯一出口。 |

**反向借用（v1 → v2）**：零。`v1.js` 不 import 任何 `v2/*`（`v1.js:6-7`），`ai.js/ai_mcts.js` 也不 import 引擎层（§3）。**借用是单向的 v2 → v1 内核**。

---

## 3. 反向依赖检查：四个内核文件有没有 import 引擎层

**结论：没有（直接障碍为零）。** 证据：

- `ai.js` 全部 7 条 import（`:9-15`）目标为 `identify/rules/evaluation/ai_mcts/endgame/belief/capabilities`，无 `engines/*`、无 `v1/v2` 专属模块。
- `ai_mcts.js` 全部 5 条 import（`:15-19`）目标为 `ai/rules/evaluation/game/value_net`，同上。
- `belief.js` 全部 3 条 import（`:15-17`）目标为 `rules/identify/evaluation`。
- `endgame.js` 唯一 import（`:20`）为 `./ai.js`（内核内部，非引擎层）。

全仓 `grep` 结果（`grep -rn "from ['\"].*engines/" --include="*.js" --include="*.mjs"`）：import `engines/*` 的只有 `games/guandan/index.js:18` 与 8 个 `tools/*.mjs`（`engine_run:8`、`check_style_axes:39`、`_bench:2`、`v2_ab_test:12`、`arena_core:6`、`partner_collision:8`、`tribute_ab:15`、`_feat_consistency_check:3`），**四个内核文件无一在列**。

> 因此「把 v1 文件归 engines/v1/、v2 文件归 engines/v2/」这一纯目录动作不会反向污染内核；障碍只在引擎侧的相对路径（§5）和决策寄生（§2 #1）。

---

## 4. 底座候选判定（按「职责是客观事实/唯一口径」标准）

| 文件 | 判定 | 理由（文件:行） | 解耦含义 |
|---|---|---|---|
| `ai.js` | **混合需拆分（首要）** | 客观能力：`enumeratePlays:92`、`estimateHands:221`、`setRng:23`、`TIERS:26`（枚举/手数/随机源/档位元数据）；决策逻辑：`CFG:34-45`（含炸弹/守门/风格偏好）、`decide:402`、`decideWithCfg:415`（MCTS/残局/信念/硬规则总入口）、`shouldYieldToPartner:761`（队友让权策略）、`effectiveCfg:64`（风格覆盖）。 | 不拆则 v2 永远 import 一个 v1 决策文件；建议把 `enumeratePlays`/`estimateHands`/`setRng`/`TIERS` 抽出共享模块（如 `core/candidate.js`），`decide*` 系列留在 v1 专属。拆分后 `ai.js` 对 `ai_mcts.js`（`:12`）、`endgame.js`（`:13`）、`belief.js`（`:14`）的 import 应随决策部分一起归 v1。 |
| `endgame.js` | **可暂留共享底座（需明确边界，不阻塞首轮解耦）** | 目标函数纯事实：`endgame.js:6-10,48-68,74-129` 只求 min-plays-to-empty，不含 v1 专属偏好；v1 自用 `ai.js:13,417`，v2 借 `v2.js:86`。风险：① `solveEndgame2:259-293` 已判负收益（`257-258`），v2 仍留开关，属 v2 实验决策；② 无顶牌/炸弹成本，是**能力缺口**而非 v1 偏见。 | 首轮可整体留 L0；若追求彻底解耦，需把「残局目标函数」做成可注入策略（v1 用出清速度、v2 另加顶牌/护家），并把 `solveEndgame2` 迁出或删除 v2 入口。 |
| `ai_mcts.js` | **v1 专属决策** | `decideMCTS` 是 IS-MCTS 搜索（`:417-485`），候选种子来自 `ai.js`（`:15,610-611`），payoff 按手数（`:417-445`）；仅 v1 路径调用（`ai.js:12,436`）。v2 不直接 import，但 `tier4` 透传（`v2.js:124`）会间接进入。 | 可整体归 `engines/v1/`；注意 `ai.js:12` 的 import 需随 `decideWithCfg` 一起迁移或改指向。 |
| `belief.js` | **纯底座候选（有条件）** | `createBelief/updateBelief/probOpponentCanBeat/likelyHasBomb/makeBeliefWorld`（`belief.js` 全文）是概率事实推断，无 v1 偏好；但**当前只有 v1 使用**（`ai.js:14`；v2 侧 `situ.js:3` 注释写「不猜牌、不用 belief」）。契约标为「v1/v2 共用信念底座」（`L0_CONTRACT.json:17-20`）与实际调用不符。 | 可留共享底座（未来 v2 可用），但需确认契约口径是否要改；不阻塞解耦。 |
| `engines/v2/*.js`（situ/compo/role/mlbel/featB35/trib） | **v2 专属（已就位）** | 均在 `engines/v2/` 目录，import 仅指向 L0 底座（`rules/evaluation/identify`）和 `ai.js` 的客观函数；`trib.js:5-8` 是纯 shim。 | 目录无需移动；只需改 `../../` → 新层级路径（§5）。 |
| `game.js / rules.js / identify.js / evaluation.js / actions.js / replay.js / capabilities.js / tribute.js / value_net.js` | **纯底座** | 规则/状态机/牌力/动作/回放/风格 schema/贡还策略/价值网络，均无 v1/v2 专属判断（各自 import 见 §1.2 外全表）；`tribute.js:12-13` 明确「上移 L0，v1/v2 共用」。 | 保持原位。 |
| `index.js`（`games/guandan/index.js`） | 底座出口 | `:12,15,18,21` 统一 re-export；无策略。 | 保持原位或随引擎注册入口调整。 |

---

## 5. 目录重组影响：需要改的 import 清单

> 目标假设：v1 决策文件归 `engines/v1/`、v2 文件已在 `engines/v2/`（保留），内核客观能力抽到共享底座（路径示例 `games/guandan/core/`，**具体位置需确认**）。下表列**所有会因移动而断的相对路径**，按「文件:行 → 新路径建议」。仅列受影响者；未列者不受影响。

### 5.1 引擎侧必改（无论是否拆 ai.js）

| 文件:行 | 现 import | 建议新路径（v1→`engines/v1/`、v2 保留 `engines/v2/`） |
|---|---|---|
| `engines/index.js:3` | `./v1.js` | `./v1/index.js`（或 `./v1/v1.js`，取决于 facade 文件名） |
| `engines/index.js:4` | `./v2.js` | `./v2/index.js`（现 `./v2.js` 与 `./v2/` 目录同名，移动后须消歧） |
| `engines/v1.js:6`（移动后） | `../ai.js` | `../../ai.js`（若 v1 决策留根目录）；若 `ai.js` 一同迁入 `engines/v1/`，则改 `./ai.js` |
| `engines/v1.js:7`（移动后） | `../tribute.js` | `../../tribute.js`（底座留根目录时） |
| `engines/v2.js:13` | `../ai.js` | 保持 `../ai.js`（v2 目录层级不变）；若拆出核心则 `../core/candidate.js` + `../v1/decision.js`（**需确认**） |
| `engines/v2.js:14` | `../endgame.js` | 保持 `../endgame.js`（若 endgame 留根）；若迁 core 则 `../core/endgame.js` |
| `engines/v2.js:15` | `../game.js` | 保持 `../game.js` |
| `engines/v2.js:17` | `../tribute.js` | 保持 `../tribute.js` |
| `engines/v2.js:18-21` | `./v2/*.js` | 若 v2.js 迁入 `engines/v2/index.js`，改为 `./{situ,compo,role,mlbel}.js` |
| `engines/v2/situ.js:6` | `../../ai.js` | 层级不变则不动；拆核心后 `../../../core/candidate.js`（**需确认**） |
| `engines/v2/situ.js:7` | `../../rules.js` | 层级不变则不动；v2 目录再下沉一层才改 |
| `engines/v2/compo.js:11` | `../../rules.js` | 同上 |
| `engines/v2/role.js:19` | `../../ai.js` | 同 situ.js:6 |
| `engines/v2/role.js:20` | `./situ.js` | 不动 |
| `engines/v2/mlbel.js:13` | `./featB35.js` | 不动 |
| `engines/v2/mlbel.js:14` | `../../ai.js` | 同 situ.js:6 |
| `engines/v2/mlbel.js:15` | `../../identify.js` | 层级不变则不动 |
| `engines/v2/featB35.js:5-6` | `../../rules.js` / `../../evaluation.js` | 层级不变则不动 |
| `engines/v2/trib.js:5-8` | `../../tribute.js` | 层级不变则不动 |

### 5.2 内核侧必改（仅在把 v1 决策文件迁入 `engines/v1/` 时）

| 文件:行 | 现 import | 建议新路径 |
|---|---|---|
| `ai.js:12`（若迁 `./ai_mcts.js`） | `./ai_mcts.js` | 随文件迁移改为同目录相对路径（若一同迁 `engines/v1/` 则保持 `./ai_mcts.js`） |
| `ai.js:13`（若迁 `./endgame.js`） | `./endgame.js` | 若 endgame 留根则 `../../endgame.js`；若一同迁则 `./endgame.js` |
| `ai.js:14`（若迁 `./belief.js`） | `./belief.js` | 若 belief 留根则 `../../belief.js`；若一同迁则 `./belief.js` |
| `ai_mcts.js:15`（若迁） | `./ai.js` | 同目录则不变；跨目录则 `./ai.js`→`../../ai.js` 或拆后的 core 路径 |
| `ai_mcts.js:16-19`（若迁） | `./rules.js` / `./evaluation.js` / `./game.js` / `./value_net.js` | 改 `../../rules.js` 等（底座留根目录时） |
| `endgame.js:20`（若 endgame 迁 core） | `./ai.js` | 若 `ai.js` 拆为 core/candidate.js 则改 `./candidate.js`（**需确认**） |

### 5.3 外部消费者（工具侧，引擎注册入口路径若变）

| 文件:行 | 现 import | 建议新路径 |
|---|---|---|
| `games/guandan/index.js:18` | `./engines/index.js` | 若注册表仍在 `engines/index.js` 则不动 |
| `tools/engine_run.mjs:8`、`check_style_axes.mjs:39`、`_bench.mjs:2`、`v2_ab_test.mjs:12`、`arena_core.mjs:6`、`partner_collision.mjs:8`、`tribute_ab.mjs:15` | `../games/guandan/engines/index.js` | 注册表路径不变则不动；若迁移则改 |
| `tools/_feat_consistency_check.mjs:3` | `../games/guandan/engines/v2/featB35.js` | v2 目录不变则不动 |
| `tools/dagger_gen.mjs:9,11`、`tools/bc_runtime.mjs:4`、`tools/check_determinism.mjs:27`、`tools/ai_selfplay.mjs:14` | `../games/guandan/ai.js` | 若 `ai.js` 拆为 core/candidate + v1/decision，这些工具按所需函数分别改指向（**需确认**，不在本次目录动作内） |

### 5.4 契约 SHA 影响（目录动作必触发）

`L0_CONTRACT.json` 中 20 项均按**路径**登记并含 SHA-256（`L0_CONTRACT.json:5-110`）。移动任一受保护文件（v1.js/v2.js/v2/*/ai.js/ai_mcts.js/belief.js/endgame.js/index.js 等）必然使 `tools/check_contract.mjs` 的 20/20 校验失败，需同步更新路径与 SHA；且治理 `docs/guandan-l0-governance.md:15-16,21,41-47,322` 要求事前声明 + 双向 A/B。**本报告仅列影响，未执行变更。**

---

## 6. 待确认清单（禁止猜值）

1. 目标目录的确切形态：`engines/v1/` 放 facade+决策文件，还是仅 facade；`ai.js` 拆分后客观能力模块的具体路径（本文用 `core/` 占位）。
2. `engines/v2.js` 是否改名为 `engines/v2/index.js`（与 `engines/v2/` 目录同名，当前共存靠扩展名区分）。
3. `belief.js` 契约角色「v1/v2 共用」与代码事实（仅 v1 用）是否需修订口径。
4. `endgame.js` 是否首轮纳入共享底座（建议纳入），还是连同目标函数一起按引擎分叉。
5. `ai.js` 拆分后 `tools/dagger_gen.mjs:9,11` 等外部工具对 `decide/enumeratePlays` 的 import 分别指向哪个新模块。

（完）
