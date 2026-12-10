# ai.js 大规模拆分设计 · 精确依赖矩阵 / 循环诊断 / 可执行方案（只读设计）

- 日期：2026-12-10；角色：只读架构设计子代理；任务来源：Lead（用户 20:3x 拍板「大规模重构」）。
- 范围：`games/guandan/ai.js`（821 行 / 9 导出）及全仓（games / tools / platform / 根 .mjs）所有消费者；内核 `ai_mcts.js`/`endgame.js`/`belief.js` 与引擎 `v1.js`/`v2.js`/`v2/*`。
- 约束：**全程只读**，未改任何代码 / 契约 / docs / 数据；唯一写入是本报告。所有行号均为当前工作树实测（已与 `reports/decoupling-depgraph-1210.md` 核对一致）。不确定处标「**需确认**」，不猜值。
- 与已有报告分工：本报告不重复 `decoupling-*` 的目录影响与门禁清单，专做 **ai.js 逐导出消费者矩阵、内部依赖、循环精确诊断、拆分落地、59 条 import 改写、零行为变化验证、风险回退**。

---

## 0. 一句话结论（先回答 Lead 的三个问题）

1. **循环依赖到底存不存在？** —— 存在，但要分清三对，且**没有一对阻断拆分**：
   - `ai.js ↔ endgame.js`：**存在模块级双向边**（`ai.js:13` 导入 `solveEndgame`；`endgame.js:20` 导入 `enumeratePlays`），但 **`endgame.js` 没有 import `decide`，只借客观枚举能力** —— 上一条假设（endgame 借 decide）**被证据推翻**。拆出 foundation 后此环自动消失。
   - `ai.js ↔ ai_mcts.js`：**真环，且是决策级** —— `ai.js:12` 导入 `decideMCTS`，`ai_mcts.js:15` 导入 `decide/decideWithCfg/shouldYieldToPartner/CFG`（决策）+ 客观函数。这是**唯一不能靠「客观/决策二分」消掉的环**；但它 100% 落在 v1 内部，收敛到 `engines/v1/` 后是「启发式种子 ↔ 搜索」的有意互递归，隔离可控，不污染 foundation。
   - `belief.js`：**单向，无环** —— `belief.js:15-17` 只 import `rules/identify/evaluation`，**没有 import ai.js**；`ai.js:14 → belief.js` 是单向边。上一条把它列为环**也被推翻**。
2. **拆分是否可行？** —— **完全可行**。9 个导出可按「4 客观 → foundation，5 决策 → engines/v1」干净二分；foundation 侧对 v1 决策**零依赖**；endgame 环随拆分自动解开；v1↔mcts 环收敛到 v1 目录内。
3. **最小妥协点在哪？** —— **v2 的 `tier2Decide` 回落**：`v2.js:13,108,124,129` 依赖 v1 的 `decide`，而 v2 三层知识全默认关时 100% 靠它出牌（`reports/v2-capability-gap-1210.md:12`）。阶段一若强行切断，v2 直接无决策可用。**此处必须妥协**：保留一条**显式、隔离、带删除标记**的跨引擎兼容桥 `engines/v1/compat.js`（纯 re-export），作为 v2 未来长出自有决策核心后唯一要删的一行；**绝不把 `decide` 塞进 foundation**（那会重新污染底座，违背用户「底座归底座」）。

---

## 1. 精确依赖矩阵：导出 → 消费者清单

全仓 grep（`--include=*.js --include=*.mjs`，排除 node_modules/.git；含静态 `import`/`export ... from` 与 5 处 `await import()`）：**53 个文件、59 条 import 语句**。按性质分：仅客观 16 文件、仅决策 9 文件、混合 28 文件。

### 1.1 `enumeratePlays`（ai.js:92，客观）
消费者（18 个文件 / 18 条）：
- games：`endgame.js:20`；`ai_mcts.js:15`；`ai_llm.js:14`；`engines/v2.js:13`；`engines/v2/mlbel.js:14`。
- tools：`bc_runtime.mjs:4`；`bc_train.mjs:11`；`bline_fairbench.mjs:9`；`bline_train.mjs:7`；`bline_train_b17.mjs:6`；`bline_train_b17v2.mjs:11`；`bline_train_mlp.mjs:5`；`belief_bench.mjs:12`；`mine_pairs.mjs:19`；`_ai_mistake_patterns.mjs:5`；`replay_analyze.mjs:5`；`v2_signal_check.mjs:12`；`vnet/replay_features.mjs:11`。
- 另：`tools/bc_runtime.mjs:89` 等为运行期调用（同 import）。

### 1.2 `estimateHands`（ai.js:221，客观）
消费者（11 个文件 / 11 条）：
- games：`ai_mcts.js:15`；`engines/v2/situ.js:6`；`engines/v2/role.js:19`。
- tools：`bc_runtime.mjs:4`；`bc_train.mjs:11`；`learn_pairs.mjs:19`；`train_pairs.mjs:24`；`v2_midstate_check.mjs:8`；`v2_signal_check.mjs:12`；`_v5_diag.mjs:7`；`vnet/replay_features.mjs:11`。

### 1.3 `setRng`（ai.js:23，客观 / 测试基础设施）
消费者（28 个文件，全部 MIX 或 OBJ）：`v3.mjs:2`、`bench2.mjs:2`、`games/guandan/ai_mcts.js:15`、`engines/v1.js:6`、`engines/v2.js:13`；tools 侧 23 个（见 §5 全量表：`dagger_gen:9`、`check_determinism:27`、`arena_core:5`、`worker:27`(动态)、`eg_worker:40`(动态)、`style_scan:41`(动态)、`v2_ab_test:13` 等）。**注意**：`ai_mcts.js:15` 虽 import `setRng`，但**全文无调用**（grep 仅命中 import 行）——属冗余导入，可在改写时顺手删（零行为变化）。

### 1.4 `TIERS`（ai.js:26，客观元数据）
唯一真实消费者：`engines/v1.js:6`（`TIERS as CORE_TIERS`）。全仓其它 `TIERS` 均为 tools 本地变量（`dagger_gen:22`、`llm_arena:15`、`cluster:60`、`baseline:29` 等，与 ai.js 无关）。`styleToTier` 导入数为 **0**。

### 1.5 `decide`（ai.js:402，决策）
消费者（32 个文件 / 32 条）：`v3.mjs:2`、`bench2.mjs:2`、`games/guandan/index.js:15`(re-export)、`sim_ai.js:3`、`ai_llm.js:14`、`ai_mcts.js:15`(别名 `heuristicDecide`)、`engines/v1.js:6`(别名 `coreDecide`)、`engines/v2.js:13`(别名 `tier2Decide`)；tools 侧 17 个（见 §5）。**生产链关键**：`platform/lobby.js:2` 经 facade `index.js:15` 拿 `decide`；`platform/ws.js:6` 走 `engines/index.js` 的 `decideWith/WithAxes` → `v1.decide` → `coreDecide`。

### 1.6 `decideWithCfg`（ai.js:415，决策）
唯一真实消费者：`ai_mcts.js:15,54`（`heuristicDecideWithCfg` 调它做候选种子）。其余仅为注释提及（`style_scan.mjs:9,164`、`platform/style_capture.js:4,12`——该文件明确禁止 import 决策函数）。

### 1.7 `shouldYieldToPartner`（ai.js:761，决策）
唯一真实消费者：`ai_mcts.js:15,310,363,562`。**ai.js 自身也调**（`:511`，但漏传 `playCards`——已知 P0 缺陷，见 `reports/v2-capability-gap-1210.md:117`，本轮重构不改语义）。

### 1.8 `CFG`（ai.js:34/821，决策）
消费者（21 个文件 / 21 条，全部 MIX/DEC）：`v3.mjs:2`、`games/guandan/ai_mcts.js:15`(别名 `AI_CFG`)、`engines/v1.js:6`(别名 `CORE_CFG`)；tools 侧 17 个（`check_determinism:27`、`arena_core:5`、`worker:27`(动态)、`eg_worker:40`(动态)、`check_style_axes:38`、`dagger_gen:11`、`baseline:53`(hash 列表)、`gen_dataset:11` 等）。**关键**：多数工具在模块顶层直接改 `CFG[t].mctsBudget = 1e9`（如 `check_determinism.mjs:31`），必须保证它们与 `decide` 读的是**同一个 CFG 单例**，否则确定性口径全崩（见 §7 风险 1）。

### 1.9 `styleToTier`（ai.js:811，决策）
**零消费者**（全仓 grep 仅定义处）。可直接移入 v1，不产生任何改写。

---

## 2. ai.js 内部依赖（决策逻辑依赖哪些客观函数）

逐个调用点（全部实测行号）：

| 调用者（决策） | 被调本文件函数 | 行号 | 性质 |
|---|---|---|---|
| `decide`(402) | `decideWithCfg` | 403 | 决策→决策 |
| `decideWithCfg`(415) | `solveEndgame`（外部） | 416-418 | 决策→客观模块 |
| `decideWithCfg` | `enumeratePlays` | 462 | **决策→客观** |
| `decideWithCfg` | `shouldYieldToPartner` | 511 | 决策→决策（**漏传第 3 参**，已知缺陷，本轮不改） |
| `decideWithCfg` | `estimateHands` | 541,542 | **决策→客观** |
| `decideWithCfg` | `CFG`（种子构造） | 444 | 决策→决策配置 |
| `decideWithCfg` | `mctsDecide`（外部） | 453 | 决策→v1 搜索 |
| `tierCfg`(52)/`effectiveCfg`(64) | `CFG` | 54,66-83 | 决策→决策配置 |
| `enumeratePlays`(92) | 自身（无递归），仅依赖 `identify/canBeat/RANKS/isWild`（外部 L0） | 96,100-101,132-136,214 | **客观，无决策依赖** |
| `estimateHands`(221) | `enumeratePlays` | 228 | **客观→客观** |
| `shouldYieldToPartner`(761) | `BOMB_TYPES`（本文件常量） | 771,788 | 决策内部 |

**判断**：
- **被决策依赖的客观函数**：`enumeratePlays`（462）、`estimateHands`（541-542）。二者被 `decideWithCfg` 直接调用 → 拆到 foundation 后，v1 决策模块需从 foundation 导入（这是允许的单向依赖：v1 → foundation）。
- **完全独立的客观函数**：`setRng`、`TIERS`（决策代码不调用；仅 `rnd()` 被 `decideWithCfg` 用 6 处：481/483/608/682/735/742，故 RNG 单例必须随 `decide` 走，见 §4）。
- **客观函数不依赖任何决策逻辑**：`enumeratePlays`/`estimateHands` 函数体内**零** `CFG`/`rnd`/`decide`/`belief`/`mcts` 引用（实测 grep 见 §4.1）→ 可安全抽离。

---

## 3. 循环依赖精确诊断（证据说话）

### 3.1 六节点有向图（含所有边）

```
ai.js ──12──> ai_mcts.js          (decideMCTS)
ai.js ──13──> endgame.js          (solveEndgame)
ai.js ──14──> belief.js           (belief 五件套)
ai.js ──9/10/11/15──> identify/rules/evaluation/capabilities
ai_mcts.js ──15──> ai.js          (enumeratePlays, estimateHands, decide, decideWithCfg, setRng, shouldYieldToPartner, CFG)  ← 环①
endgame.js ──20──> ai.js          (enumeratePlays ONLY)                                                                    ← 环②
belief.js ──15/16/17──> rules/identify/evaluation  (无 → ai.js)                                                            ← 无环
v1.js ──6──> ai.js               (decide, setRng, TIERS, CFG)
v2.js ──13──> ai.js              (decide, setRng, enumeratePlays)
v2.js ──14──> endgame.js         (solveEndgame, solveEndgame2)
v2/v2/{situ,role}.js ──6/19──> ai.js (estimateHands)
v2/v2/mlbel.js ──14──> ai.js     (enumeratePlays)
v1.js / v2.js 无互 import；ai.js/ai_mcts/endgame/belief 无 → engines/* （与 depgraph §3 一致）
```

### 3.2 所有环（仅 2 个）

- **环① `ai.js ↔ ai_mcts.js`（真环、决策级、不可由客观/决策二分消掉）**
  - 正向：`ai.js:12` `import { decideMCTS as mctsDecide }`，调用点 `ai.js:453`。
  - 反向：`ai_mcts.js:15` 一次性导入 7 个符号；其中**决策类** `decide as heuristicDecide`（调用于 `:280,611`）、`decideWithCfg`（`:54`）、`shouldYieldToPartner`（`:310,363,562`）、`CFG as AI_CFG`（`:39` seedCfgFor）；**客观类** `enumeratePlays`（`:265,342,380,462,548`）、`estimateHands`（`:387,440-442`）、`setRng`（未使用）。
  - 语义：`ai.js:436-453` 注释明写「decide → decideMCTS → 候选种子 → 递归防护」，`ai_mcts.js:34,602` 注释确认互递归是刻意设计（tier4/5 启发式种子）。**这是保留环，不是错误**。
- **环② `ai.js ↔ endgame.js`（模块级、借客观能力、拆后自动消）**
  - 正向：`ai.js:13` 导入 `solveEndgame`，调用点 `ai.js:416-418`（tier≥4 残局短路）。
  - 反向：`endgame.js:20` **只导入 `enumeratePlays`**，调用点 `:56,83,171,213,268`。
  - **核实结论：`endgame.js` 没有 import `decide`，没有 import 任何决策符号**（grep `decide` 在 endgame.js 仅命中 `:257` 注释「已从 decide() 摘除」）。环② 在模块层真实存在，但在**能力层是单向的**：endgame 只要客观枚举。拆分后 `endgame → foundation/enumeration`、`v1/decision → foundation/endgame`，环② 消失。
- **`belief.js` 不在任何环**：`belief.js:15-17` 无 → ai.js，仅 `ai.js:14 → belief.js`。上一条消息把它列为环节点**不成立**。
- **v1/v2 之间零直接边**：`v1.js:6-7` 只 import ai.js/tribute.js；`v2.js:13-21` 无 `v1`。跨引擎唯一耦合是 v2 借 `decide`（§0.3）。

---

## 4. 拆分方案（可执行）

### 4.1 目标目录与文件职责

```
games/guandan/
├── foundation/                      ← 客观能力底座（新增目录）
│   ├── rng.js                       ← RNG 单例 + setRng + rnd + TIERS
│   ├── enumeration.js               ← enumeratePlays / estimateHands / power / fullDeck / playedIds / countBigOutside / countJokersOutside
│   ├── endgame.js                   ← 原 games/guandan/endgame.js 整体迁入（import 改指向 ./enumeration.js）
│   └── belief.js                    ← 原 games/guandan/belief.js 迁入（import 路径 ../rules.js 等；无循环）
├── engines/
│   ├── v1/
│   │   ├── index.js                 ← 原 engines/v1.js（facade），路径改 ./decision.js + ../../foundation/*
│   │   ├── decision.js              ← ai.js 的决策部分（CFG / decide / decideWithCfg / shouldYieldToPartner / styleToTier + 私有决策 helper）
│   │   ├── ai_mcts.js               ← 原 games/guandan/ai_mcts.js 迁入
│   │   └── compat.js                ← 【最小妥协桥】只 re-export decide 给 v2，带删除标记
│   ├── v2/
│   │   ├── index.js                 ← 原 engines/v2.js；import 改指 foundation + v1/compat.js
│   │   └── {situ,compo,role,mlbel,featB35,trib}.js  ← 位置不变，import 指向 ../../foundation/enumeration.js
│   └── index.js                     ← 注册表，改 ./v1/index.js、./v2/index.js
└── index.js                         ← facade `:15` 改从 ./engines/v1/decision.js re-export decide
```

> **`endgame.js`/`belief.js` 迁 foundation 属可选**：为「底座归底座」的结构彻底性推荐迁；若追求最小 diff，可留根目录、仅改 endgame 的 import 指向 foundation/enumeration.js。**两者均不产生环**（见 §3）。

### 4.2 逐函数归位（ai.js 9 导出 + 私有 helper）

| 函数 / 常量（ai.js 行号） | 目标文件 | 依赖（迁入后） | 理由 |
|---|---|---|---|
| `RNG`/`setRng`/`rnd`(20-24) | `foundation/rng.js` | 无 | 客观可复现性基础设施；**必须单例共享**（decide 用 rnd，工具用 setRng） |
| `TIERS`(26-32) | `foundation/rng.js` | 无 | 纯元数据 |
| `power`(86-89)、`enumeratePlays`(92-217)、`estimateHands`(221-246) | `foundation/enumeration.js` | `../identify.js`、`../rules.js`、`../evaluation.js` | 客观事实；函数体零决策依赖（§2） |
| `fullDeck`/`DECK_CACHE`(245-251)、`playedIds`(253-261)、`countBigOutside`(370-380)、`countJokersOutside`(382-391) | `foundation/enumeration.js` | 同上 | 客观牌计数；被 decide 用，但不含偏好 |
| `CFG`(34-45)、`TYPE_HARDNESS`(47-50)、`tierCfg`(52-55)、`effectiveCfg`(57-84)、`STYLE_DEBUG`(63) | `engines/v1/decision.js` | `../capabilities.js`(STYLE_CFG_KNOBS) | v1 风格/档位偏好 |
| `BELIEF_KEY`/`BELIEF_MCTS_HAND_MAX`(268-273)、`getOrCreateBelief`/`syncBelief`/`beliefPressure`/`beliefScore`(276-364) | `engines/v1/decision.js` | `../../foundation/belief.js` | 信念打分是 v1 策略（组内归一化的加权），非纯推断 |
| `BOMB_TYPES`/`isBombType`(366-368) | `engines/v1/decision.js` | 无 | 炸弹策略常量 |
| `decide`(402-404)、`decideWithCfg`(415-746) | `engines/v1/decision.js` | foundation/enumeration、foundation/rng、foundation/endgame、foundation/belief、`./ai_mcts.js`、`../capabilities.js` | v1 决策主干 |
| `shouldYieldToPartner`(761-809)、`styleToTier`(811-819) | `engines/v1/decision.js` | 前者用本文件 BOMB_TYPES | v1 策略 / 零消费者 |

### 4.3 foundation 纯度证明（关键不变量）

迁入后 foundation 三个模块的 import 闭合集：
- `foundation/rng.js`：无 import。
- `foundation/enumeration.js` → `../identify.js`、`../rules.js`、`../evaluation.js`（全 L0 底座，原 `ai.js:9-11`）。
- `foundation/endgame.js` → `./enumeration.js`（原 `endgame.js:20` 换源）。
- `foundation/belief.js` → `../rules.js`、`../identify.js`、`../evaluation.js`（原 `belief.js:15-17`，无 ai.js）。
- **结论：foundation 对 `engines/v1/*` 零 import，对 `decision.js` 零 import → 环①被关在 v1 内，环②消失，底座干净。**

### 4.4 v2 的 `decide` 怎么办：专业判断 + 最小妥协

**重新评估 Lead 上一轮「decide 暂留底座共用」**：**不可行，应否决**。理由：
1. `decide` 内部含 tier2 炸弹概率拦截（`ai.js:725-737`）、守卫（`:690-700`）、队友让权（`:510-513`）、tier4/5 MCTS（`:435-455`）——全是 v1 偏好，塞进 foundation 等于让底座重新长出决策，直接违背用户「底座归底座」与「v1/v2 独立发展」。
2. v2 借它是**事实寄生**（`reports/v2-capability-gap-1210.md:12,119`：v2 四阶段全回落它），不是客观能力借用；把它标成底座只会掩盖技术债。

**最小妥协方案（推荐）**：
- 新建 `engines/v1/compat.js`：仅一行 `export { decide as fallbackDecide } from './decision.js';`，顶部注释 `// COMPAT BRIDGE: v2 回落用；v2 自有决策核心落地后删除本文件及其唯一 import（v2/index.js）`。
- `engines/v2/index.js:13` 改为 `import { fallbackDecide } from '../v1/compat.js';` 并把调用点 `:108,124,129` 的 `tier2Decide` 统一改名（**只改标识符，不改参数与调用顺序**）；`:142` 的 `export { setRng }` 改从 foundation/rng re-export。
- 该桥是**唯一跨引擎决策依赖**，被隔离在一行、有明确删除条件（v2 长出领出/跟牌/残局/炸弹自有知识后）。这是阶段一能做到的最深解耦；**彻底消除需先实现 v2 自有决策核心，属下一轮工作，本轮标注「需确认/后续议题」**。

### 4.5 环①在 v1 内如何处置

`engines/v1/decision.js ↔ engines/v1/ai_mcts.js` 的互递归**保留**（`ai_mcts.js` 调 `decideWithCfg` 做候选种子；`decision.js` 调 `mctsDecide` 做 tier4/5）。它收敛在 v1 单目录内，不跨层，且 `ai_mcts.js:36-42,436,602` 的递归防护逻辑必须原样保留。**不建议阶段一强拆**（拆需抽出「启发式种子打分器」为第三个模块，收益小、风险高）；列为阶段二可选项。

---

## 5. 59 条 import 改写清单（路径映射 + 全量表）

### 5.1 路径映射规则

| 原路径形态 | 客观函数新路径 | 决策函数新路径 |
|---|---|---|
| `games/guandan/*.js` 内 `./ai.js` | `./foundation/enumeration.js`（enumeratePlays/estimateHands）、`./foundation/rng.js`（setRng/TIERS） | `./engines/v1/decision.js`（decide/decideWithCfg/shouldYieldToPartner/CFG/styleToTier） |
| `games/guandan/engines/v1.js` | `../foundation/rng.js` | `./decision.js` |
| `games/guandan/engines/v2.js`（→v2/index.js） | `../foundation/enumeration.js`、`../foundation/rng.js` | `../v1/compat.js`（仅 fallbackDecide） |
| `games/guandan/engines/v2/*.js` | `../../foundation/enumeration.js` | —（无决策 import） |
| `games/guandan/endgame.js`（→foundation/endgame.js） | `./enumeration.js` | — |
| `tools/*.mjs` | `../games/guandan/foundation/{enumeration,rng}.js` | `../games/guandan/engines/v1/decision.js` |
| `tools/vnet/*.mjs` | `../../games/guandan/foundation/{...}.js` | `../../games/guandan/engines/v1/decision.js` |
| 根 `v3.mjs`/`bench2.mjs` | `./games/guandan/foundation/{...}.js` | `./games/guandan/engines/v1/decision.js` |

### 5.2 全量语句表（文件:行 → 新 import）

> 记号：`E`=foundation/enumeration.js，`R`=foundation/rng.js，`D`=engines/v1/decision.js，`C`=engines/v1/compat.js。路径按 §5.1 相对化。

**games 侧（10 文件 / 10 条）**
| 文件:行 | 原 | 新 |
|---|---|---|
| `games/guandan/index.js:15` | `export {decide} from './ai.js'` | `export {decide} from './engines/v1/decision.js'` |
| `games/guandan/sim_ai.js:3` | `{decide}` | `{decide} from './engines/v1/decision.js'` |
| `games/guandan/ai_llm.js:14` | `{decide,enumeratePlays}` | 拆：`{decide} from './engines/v1/decision.js'` + `{enumeratePlays} from './foundation/enumeration.js'` |
| `games/guandan/ai_mcts.js:15` | 7 符号混合 | 拆：`{decide,decideWithCfg,shouldYieldToPartner,CFG as AI_CFG} from './decision.js'`（迁入 v1 后同目录）+ `{enumeratePlays,estimateHands} from '../../foundation/enumeration.js'`；`setRng` 冗余**删** |
| `games/guandan/endgame.js:20` | `{enumeratePlays} from './ai.js'` | 迁入 foundation 后 `{enumeratePlays} from './enumeration.js'` |
| `games/guandan/engines/v1.js:6` | 4 符号混合 | 迁入 v1/index.js 后：`{decide,CFG} from './decision.js'` + `{setRng,TIERS} from '../../foundation/rng.js'` |
| `games/guandan/engines/v2.js:13` | `{decide as tier2Decide,setRng,enumeratePlays}` | `{fallbackDecide as tier2Decide} from '../v1/compat.js'` + `{enumeratePlays} from '../foundation/enumeration.js'` + `{setRng} from '../foundation/rng.js'` |
| `games/guandan/engines/v2/situ.js:6` | `{estimateHands}` | `{estimateHands} from '../../foundation/enumeration.js'` |
| `games/guandan/engines/v2/role.js:19` | `{estimateHands}` | 同上 |
| `games/guandan/engines/v2/mlbel.js:14` | `{enumeratePlays}` | `{enumeratePlays} from '../../foundation/enumeration.js'` |

**根 .mjs（2 文件 / 2 条）**：`v3.mjs:2`、`bench2.mjs:2` → 混合拆 `./games/guandan/engines/v1/decision.js`（decide/CFG）+ `./games/guandan/foundation/rng.js`（setRng）。

**tools 侧（41 文件 / 47 条）** —— 统一前缀 `../games/guandan/`（`vnet/` 子目录用 `../../games/guandan/`）：
- **仅决策**（decide/CFG）：`tools/ai_selfplay.mjs:14`、`roundrobin.mjs:4`、`test_record.mjs:9`(动态)、`gen_games.mjs:12`(动态)、`style_scan.mjs:41`(动态)、`worker.mjs:27`(动态 CFG)、`trace_decisions.mjs:12`、`_loss_profile.mjs:3` → `D`。
- **仅客观**：`tools/_ai_mistake_patterns.mjs:5`、`replay_analyze.mjs:5`、`bline_train.mjs:7`、`bline_train_b17.mjs:6`、`bline_train_b17v2.mjs:11`、`bline_train_mlp.mjs:5`、`learn_pairs.mjs:19`、`train_pairs.mjs:24`、`v2_ab_test.mjs:13`(setRng→R)、`vnet/replay_features.mjs:11` → `E` / `R`。
- **混合（拆两行，保留原别名与顶层 CFG[t].mctsBudget 改写）**：`tools/dagger_gen.mjs:9,11`；`tools/check_determinism.mjs:27`；`tools/arena_core.mjs:5`；`tools/bline_fairbench.mjs:9`；`tools/llm_arena.mjs:9`；`tools/_lead_race.mjs:3`；`tools/check_style_axes.mjs:38`；`tools/endgame_bench.mjs:5`；`tools/mine_pairs.mjs:19`；`tools/v2_midstate_check.mjs:7,8`；`tools/v2_signal_check.mjs:11,12`；`tools/check_dataset.mjs:6`；`tools/vnet/test_fastgame.mjs:3`；`tools/vnet/gen_rollout_averages.mjs:28`；`tools/belief_bench.mjs:9,12`；`tools/_eg2_bench.mjs:5`；`tools/_analyze_turn.mjs:3`；`tools/_v5_diag.mjs:5,7`；`tools/tribute_ab.mjs:14`；`tools/bc_runtime.mjs:4`(仅客观 E)；`tools/bc_train.mjs:11`(仅客观 E)；`tools/gen_dataset.mjs:9,11`；`tools/eg_worker.mjs:40`(动态) → `D` + `E`/`R`。

### 5.3 非 import 但必须同步的硬编码路径（易漏，必改）

| 文件:行 | 内容 | 改法 |
|---|---|---|
| `tools/check_style_axes.mjs:424` | `readFileSync(new URL('../games/guandan/ai.js', ...))` 做 F 项源码扫描（要求新文件含 `STYLE_CFG_KNOBS` 且无本地 `STYLE_CFG_KEYS`） | 改指 `../games/guandan/engines/v1/decision.js`；**否则 F 项必 FAIL** |
| `tools/baseline.mjs:53` | hash 兜底列表含 `games/guandan/ai.js` | 改为 foundation 两文件 + `engines/v1/decision.js`（或按 Lead 决定移出列表） |
| `games/guandan/engines/index.js:3,4` | `./v1.js`、`./v2.js` | 改 `./v1/index.js`、`./v2/index.js` |
| `games/guandan/index.js:2` 注释、`tools/engine_run.mjs:1,154`、`tools/style_scan.mjs:30`、`tools/train_pairs.mjs:58`、`games/guandan/capabilities.js:3,6,7,9,23,34,35`、`games/guandan/evaluation.js:8,15`、`games/guandan/belief.js:36,42,387`、`platform/style_capture.js:56` | 文档中提到 `ai.js` | 表述更新为新模块名（**需确认**哪些保留为历史快照；报告类按治理可保留） |
| `dsh.experiments.json:65,426` | owner = `games/guandan/ai.js` | 改 `games/guandan/engines/v1/decision.js`（自由文本，check_experiments 只校验字段存在，`reports/decoupling-impact-1210.md:144`） |
| `games/guandan/L0_CONTRACT.json:12-16` | ai.js 项（P-1，SHA `3a642b...`） | 移出该项；按 §6.3 决定 foundation 新文件是否入契约 |

---

## 6. 零行为变化验证（逐步可执行）

### 6.1 拆分前先取基线（当前工作树，未改）

```bash
cd /root/workspace/MUSE/guandan/muse-games
# ① 确定性 12/12（JSON 落盘，含每局 steps / winner / history 摘要）
node tools/check_determinism.mjs --json > /tmp/before-determinism.json
# ② 扩大样本 30 组（覆盖 naive/启发式/MCTS+信念/混合）
node tools/check_determinism.mjs --groups 30 --json > /tmp/before-determinism30.json
# ③ 客观函数逐字节快照：同批手牌枚举 + 手数估计的 JSON 哈希（在仓库根执行）
node --input-type=module <<'EOF' > /tmp/before-objective.json
import {createHash} from 'node:crypto';
import {enumeratePlays,estimateHands} from './games/guandan/ai.js';
import {buildDeck} from './games/guandan/rules.js';
const deck=buildDeck(); const hs=[];
for(let s=1;s<=20;s++){let seed=s*7919;const r=()=>((seed=(seed*1103515245+12345)>>>0)/2**32);const d=[...deck].sort(()=>r()-0.5);hs.push({hand:d.slice(0,27),level:'2',prev:d[27]?{info:{type:'single',power:10}}:null});}
const snap=hs.map(({hand,level,prev})=>({p:enumeratePlays(hand,level,prev).map(x=>x.cards.map(c=>c.id).sort().join(',')+'|'+x.info.type),e:estimateHands(hand,level)}));
console.log(createHash('sha256').update(JSON.stringify(snap)).digest('hex'));
EOF
```

### 6.2 拆分后逐项比对

```bash
cd /root/workspace/MUSE/guandan/muse-games
# ③ 客观函数快照比对（新路径）
node --input-type=module <<'EOF' > /tmp/after-objective.json
import {createHash} from 'node:crypto';
import {enumeratePlays,estimateHands} from './games/guandan/foundation/enumeration.js';
import {buildDeck} from './games/guandan/rules.js';
const deck=buildDeck(); const hs=[];
for(let s=1;s<=20;s++){let seed=s*7919;const r=()=>((seed=(seed*1103515245+12345)>>>0)/2**32);const d=[...deck].sort(()=>r()-0.5);hs.push({hand:d.slice(0,27),level:'2',prev:d[27]?{info:{type:'single',power:10}}:null});}
const snap=hs.map(({hand,level,prev})=>({p:enumeratePlays(hand,level,prev).map(x=>x.cards.map(c=>c.id).sort().join(',')+'|'+x.info.type),e:estimateHands(hand,level)}));
console.log(createHash('sha256').update(JSON.stringify(snap)).digest('hex'));
EOF
diff /tmp/before-objective.json /tmp/after-objective.json && echo "客观函数逐字节一致 ✅"
# ①② 确定性复跑并 diff
node tools/check_determinism.mjs --json > /tmp/after-determinism.json
node tools/check_determinism.mjs --groups 30 --json > /tmp/after-determinism30.json
diff /tmp/before-determinism.json /tmp/after-determinism.json && echo "12/12 全字段一致 ✅"
diff /tmp/before-determinism30.json /tmp/after-determinism30.json && echo "30/30 全字段一致 ✅"
# 全部门禁（含契约 N/N、模块 16/16、实验 flag 严格校验）
npm run test:full
# 确认零残留旧 import
grep -rn --include='*.js' --include='*.mjs' -E "from ['\"][^'\"]*guandan/ai\.js['\"]|from ['\"]\./ai\.js['\"]" . && echo "!!! 仍有残留" || echo "旧 ai.js import 清零 ✅"
```

### 6.3 契约更新流程（拆分必然改 TREE/SHA）

1. `L0_CONTRACT.json` 删除 `games/guandan/ai.js` 项（`:12-16`）；新增 foundation 客观模块项（`enumeration.js`/`rng.js`/`endgame.js`/`belief.js`，**level/role 按底座语义写**）——**新增几项 → 契约总数从 20 变多少，Lead 需拍板**：本报告设计为 12 原有保留 + 至少 2 新增 foundation 文件 = 14 保留 + 8 移出 = **22 项（非备忘 §53 的 13/7=20；口径差异「需确认」）**。若 Lead 决定新模块不入契约，则维持 12/8=20（但违背「门禁只锁底座」的字面语义）。
2. 按 `docs/guandan-l0-governance.md:15-21,41-47`：事前声明 → 备份 → 更新 `sha256`（可用 `sha256sum <file>` 或 `node tools/check_contract.mjs --json` 看差异）→ `node tools/check_contract.mjs` 须输出 `N/N` 且退出 0。
3. `node tools/check_experiments.mjs --strict`（owner 改路径不触发 flag 名单变化；`reports/decoupling-impact-1210.md:147`）。
4. 同步文档计数：按 `reports/decoupling-impact-1210.md:104-113` 的清单改 docs（本轮任务**不在子代理执行范围**，仅列流程）。
5. 双端成对提交：`docs/L1-HANDOFF.md:84-101` 的 `commit-tree` 流程不变，TREE 内容变；两端同 TREE/作者/日期/说明 → 同 hash。prod 落地后按 `:103-113` 查未完成对局为 0 → restart → health。
6. `scripts/generate_retirement_candidates.mjs:125` 的「20 文件 / 20/20」文案随新计数改（`:162` 动态不用改）。

---

## 7. 风险与回退（5 个最大风险）

| # | 风险 | 证据 / 后果 | 对策 |
|---|---|---|---|
| 1 | **CFG 单例被拆成两份** | 20+ 工具在顶层 mutate `CFG[t].mctsBudget`（`check_determinism.mjs:31`、`arena_core.mjs:14`…）；若工具与 `decide` 读到不同对象，MCTS 时间预算失效 → 确定性 12/12 FAIL、胜率漂移 | `CFG` 只在 `engines/v1/decision.js` 定义一次；所有工具从 `D` 导入；改写后 `grep -rn "const CFG" games/ tools/` 确认唯一；用 §6.2 的 diff 兜底 |
| 2 | **RNG 单例被拆 / setRng 失效** | `setRng` 切的是 `ai.js:22` 的模块级 `RNG`，`decide` 用 `rnd()`（6 处）；若 foundation/rng 与 v1/decision 各持一份 RNG，同 seed 不复现 | `foundation/rng.js` 导出 `rnd`（原私有 `const rnd` 改为 `export const rnd`），v1/decision 从它导入；`setRng` 唯一定义在 rng.js；`v1.js`/`v2.js` 的 setRng 透传必须指向同一实例；12/12 diff 验证 |
| 3 | **v2 compat 桥行为漂移** | `v2.js:108,124,129` 三处调用；若改名时误改参数/调用顺序，或桥里加了包装逻辑，v2 决策逐字节变 | `compat.js` 只允许 `export { decide as fallbackDecide } from './decision.js'` 一行；三处调用仅改标识符；对 v2 固定 seed 跑 A/B hash（用 `tools/v2_ab_test.mjs` 同 seed 镜像）比对 before/after |
| 4 | **59 条 import 漏改 / 路径层级错** | 53 文件、静态+动态 5 处；`tools/vnet/*` 是两级 `../../`，tools 根是一级 `../`；漏一条即运行时 `ERR_MODULE_NOT_FOUND` | 用脚本批量改后 `grep` 校验零残留（§6.2 末条）；`node --check` 全量语法；`npm run test:full` 跑通所有工具链入口 |
| 5 | **契约 SHA / 双端 TREE 不一致** | 移动文件必改多路径 SHA（`L0_CONTRACT.json:12-16` 及 foundation 新项）；双端若 TREE 不同，commit-tree hash 不同 → 生产门禁失败 | 严格按 §6.3 + `docs/L1-HANDOFF.md:84-101`；先本机 `git ls-tree -r HEAD` vs prod 比对再提交；任何 hash 不符立即停 |
| 6（附加） | **v1↔mcts 互递归被误当错误「修掉」** | `ai_mcts.js:36-42,436,602` 的防护是刻意的；若改了 seedCfg 逻辑会改变 tier4/5 行为 | 阶段一明确「保留环」，decision.js 与 ai_mcts.js 同目录迁移、逐行原样搬；不重构其内部 |

**回退策略**：拆分前打 git tag（如 `pre-ai-split-1210`）；任一验证 FAIL → `git reset --hard <tag>` 恢复全部 53 文件 + 契约 + docs，重新按 §4 收敛。因本轮是纯物理拆分（无算法改动），回退无数据迁移成本；但**双端提交后**回退须两端同步 commit-tree 反向提交，不可单边 reset。

---

## 8. 待确认清单（禁止猜值）

1. foundation 新模块是否纳入 L0 契约、契约最终项数（§6.3：22 vs 20 口径差异）；Lead 拍板。
2. `endgame.js`/`belief.js` 是否物理迁入 foundation（推荐迁，但最小 diff 可留根）；不影响环的诊断结论。
3. v2 compat 桥的删除条件与时点（依赖「v2 自有决策核心」排期）；本轮只登记技术债。
4. `foundation/enumeration.js` 与 `foundation/rng.js` 是否合并为单文件（影响契约项数与 import 路径；本报告按两文件设计）。
5. `styleToTier` 零消费者，是否直接删除（本轮按保留移入 v1 处理，零行为变化）。

（完）
