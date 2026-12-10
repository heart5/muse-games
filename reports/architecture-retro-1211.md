# 体系复盘：从现有结构到积木式组合

- 日期：2026-12-11
- 性质：只读复盘 + 方案，**本轮不改代码**
- 输入：两个只读子代理的全仓扫描 + 主办复核关键断言
- 目标形态：底座 / 公共设施 / 风格 / 模型能力 四维解耦，像搭积木一样组合，之后专攻两个引擎优化

---

## 一、现状：四层已经存在，但不是积木

当前治理分层（docs/guandan-l0-governance.md:15-22）：

| 层 | 内容 | 门禁 |
|---|---|---|
| P-1 受保护核心 | `foundation/{rng,enumeration,endgame,belief}.js`（4 项） | 契约 + 事前声明 + 双向验证 |
| P-2 共享服务 | evaluation/rules/identify/actions/replay/capabilities/game/tribute/bc_runtime/engines/index（10 项） | 契约 + 逐字等价 |
| P-3 引擎 | v1/{index,decision,ai_mcts,compat}、v2.js、v2/* | 引擎自有 A/B |
| P-3 其它 | 其余 | 常规 |

**问题不在分层缺失，而在层内有同构重复、层间越过接口直连。**

```dsh-ui
{"type":"stack","title":"四个解耦阻塞点","children":[{"type":"compare","items":[{"title":"① v2 寄生 v1","badge":"最大阻断","rows":[["证据","v2.js:13 import compat.js"],["调用","v2.js:136/165/184/189 四处 fallbackDecide"],["后果","v2 永远不是独立引擎"]]},{"title":"② 两套 v1 内核","badge":"2435 行重复","rows":[["新核心","v1/index.js + decision.js + foundation"],["旧核心","v1.js + ai.js + ai_mcts.js + belief.js + endgame.js"],["注册","只有新核心入 engines/index.js"]]},{"title":"③ 风格绑强度","badge":"三轴失正交","rows":[["证据","styleToTier: aggressive→3, conservative→2"],["双默认","lobby.js:17 aggressive vs capabilities.js:60 balanced"],["后果","换引擎风格即失效"]]},{"title":"④ 牌力多实现","badge":"铁律12漏洞","rows":[["Node侧",">=15 散落 6+ 处"],["浏览器侧","replay-core.js:204-206, app.js:1827 完全绕开 evaluation"],["后果","改口径必漏改前端"]]}]}]}
```

---

## 二、逐项事实清单（核心问题）

### 1. v2 至今不是独立引擎
- `engines/v2.js:13` import `./v1/compat.js`；compat.js:2 一行 re-export v1/decision.decide。
- `v2.js:136 / 165 / 184 / 189` 共 4 处调用 `fallbackDecide`。
- v2 的知识层（compo/role/mlbel/tempo/topguard）本身只依赖 foundation/rules/identify，
  但它们**默认全部关闭**（`LAYERS={compo:false,role:false}`，mlbel 需 env 显式开）。
- ~~删掉 compat 桥即可切断，不需要重写知识层~~ **更正（2026-12-11 动手前复核）**：
  这句话严重低估了工作量。v2 自己真正实现的只有三块——贡还（`decideTributeFor`，已上移 L0）、
  残局（`solveEndgame`，foundation 提供）、阶段二的两个领出拦截层（tempo/topguard，默认关）。
  **其余全部决策（跟牌、领出评分、炸弹、队友配合、MCTS）都走 `fallbackDecide`**，
  其背后是 `engines/v1/decision.js:184-590` 约 407 行 + `ai_mcts.js` 680 行的完整搜索核心。
  compat.js 虽只有一行 re-export，但它指向 v1 的整个决策主体。
  **删桥 = 必须给 v2 造一个能独立工作的决策核心 = 重写 v2 主体**，
  不是零行为变化的重构，会改变 v2 全部出牌行为。
- 治理文档:17 的措辞"待 v2 长出自有决策核心后删除"正是这个意思——前提是"长出核心"，
  不是"删桥即独立"。

### 2. 新旧两套 v1 内核并行（2435 行重复代码）
- 新：`engines/v1/index.js:6` → `v1/decision.js` → foundation 四件套。
- 旧：`engines/v1.js:6` → `ai.js:13-14` → 旧 `endgame.js` / `belief.js`，`ai_mcts.js:15` → ai.js。
- `engines/v1.js` **无任何引用者**（已核实），是僵尸 facade。
- 旧内核仍被 3 个 bench 工具引用：`endgame_bench.mjs`、`_eg2_bench.mjs`、`belief_bench.mjs`、`bline_fairbench.mjs`。
- 铁律 12 的违规（内联 `>=15`）**全部集中在旧内核**，新核心已合规。
- 旧 `endgame.js:20` 还在 `import { enumeratePlays } from './ai.js'`，是一套闭环的重复实现。

### 3. 风格与强度绑死（三轴不正交）
- ~~`styleToTier` 绑死两维~~ **更正（2026-12-11 动手前复核）**：`styleToTier`
  （`decision.js:591`、`ai.js:811`）全仓**零消费者**，早已不参与决策
  （ai-split-design-1210.md:318）。它只是死代码，不构成活跃耦合，删它无收益也无风险。
- ~~双默认风格是缺陷~~ **更正**：`platform/lobby.js:17`=aggressive 与
  `capabilities.js:60`=balanced 的区分是**刻意设计**（lobby.js:7-17 详述）：
  前者是业务默认（没人选过时），后者是脏值清洗默认（必须中立）。两者刻意不同，
  防止脏数据把 AI 悄悄变激进、击穿 L1-3。`check_platform_style.mjs:363-368` J3 门禁锁死此不变量。
  **统一默认风格 = 错误方向，撤销。**
- 风格旋钮的**唯一消费点**是 v1 core 的 `decision.js:48-68 effectiveCfg` 和 `ai_mcts.js:48-51`；
  `v2.js:70-71` 明说知识层不读旋钮，只把它透传给 fallbackDecide。
  → **换引擎 = 风格失效**，无法积木式组合。
- `check_style_axes.mjs` 的 29 项不变式锁的是"当前接线与零行为变化"（A/B/C/D/E/F 组），
  不是干净抽象；任何解耦都会大面积红灯，形成回归阻力。

### 4. 牌力数值多份实现（铁律 12 漏洞）
- 合规真源：`evaluation.js:17-19/26-28/34-45`。
- 重复实现：
  - 浏览器侧 `public/replay-core.js:204-206`、`public/app.js:1757/1827` 内联 1000/900/800 顺位算法，
    完全绕开 evaluation（该模块无 Node 依赖，本可直接 import）。
  - `identify.js:105` 内联 `RANKS.indexOf(key)+2`，与同文件:77 的 cardValue 转调两种口径并存。
  - `>=15` 判"级牌以上"散落：foundation/enumeration.js:192、v1/decision.js:338/413/459/522、
    v2/featB35.js:54、compo.js:73。
- 复核修正：compo.js:73 的 `naturalValue(c)>=15` 是**冗余断言**（naturalValue 上限 14，
  王/级牌已由同句前两个条件覆盖），不是功能 bug。
- `evaluation.js:13` import rules、`rules.js:42-50` 反向转调 evaluation，形成循环依赖
  （evaluation.js:10-13 注释自认）。

### 5. 模型能力是 env 补丁，不是可组合层
- ML 信念层：`v2.js:23` import mlFollow，`:42` 读 `GD_V2_MLBEL==='1'`，
  `:135-140` 包在 tier2 回落外层；`mlbel.js:61-65` env gate，仅改 pass↔play 一个维度。默认 OFF。
- tier5 的 belief 写死在 `CFG[5].belief=true`（decision.js:28）。
- 复核修正：子代理称"belief 静默失效 bug"——实际 `ai_mcts.js:95-101` 注释显示该问题
  **已于 2026-12-03 修复**，`if (opts.beliefWorld)` 分支存在。这个说法不成立。
- 结论仍是：模型能力目前没有统一的声明/注入接口，全靠 env + tier 绑定。

### 6. 平台门面越权
- `games/guandan/index.js:15` 把 v1/decision.decide re-export 成公共门面；
  `platform/lobby.js:2` 的 `decide` 是死导入（全文件无调用）。
- 平台实际只用 `decideWith/decideWithAxes/getEngine`，死耦合应删。

---

## 三、积木式目标形态

按你提的四个维度，建议映射成**四个可独立替换的插座**：

```dsh-ui
{"type":"steps","title":"积木式架构（目标）","items":[{"label":"底座 Foundation","status":"current","detail":"客观事实：牌力/规则/识别/枚举/残局/信念。已有，需清重复实现与循环依赖"},{"label":"公共设施 Platform Services","status":"current","detail":"回放/对局状态/实验开关/确定性 RNG。已有，需删门面死耦合"},{"label":"风格 Style","status":"current","detail":"覆盖集 + 能力声明，跨引擎可注入。现状绑 tier、只在 v1 生效"},{"label":"模型能力 Capability","status":"current","detail":"ML 信念/MCTS/残局求解作为可选积木，声明式开关，不绑 tier/引擎"},{"label":"引擎 v1 / v2","status":"current","detail":"各自只依赖上述插座；v2 断 compat；两引擎独立 A/B"}]}
```

四条组合规则（建议写成新铁律）：
1. **依赖单向**：底座 ← 公共设施 ← 能力 ← 引擎 ← 平台，不得反向 import。
2. **能力声明化**：能力以对象注入，不用 `process.env` 在决策路径中现读；env 只做实验开关。
3. **三轴正交**：strength / style / engine 三者互不推导（当前决策链已满足；`styleToTier` 是零消费者死代码，P2 清理即可）。
4. **数值唯一出口**：牌力、阈值语义只在 evaluation 定义，浏览器侧共用。

---

## 四、修复优先级与代价

| 序 | 项 | 收益 | 代价/风险 | 建议 |
|---|---|---|---|---|
| ~~P0~~ → P2 | 删 `styleToTier` | ~~三轴正交~~ 实为清理死代码 | **零消费者**（ai-split-design-1210.md:318 早已记录），删了不改变任何行为 | 降级为 P2 清理 |
| ~~P0~~ 撤销 | ~~统一默认风格~~ | — | **错误方向**：双默认（业务 aggressive / 清洗 balanced）是刻意安全设计（lobby.js:7-17），J3 门禁锁死“必须不同”。统一会击穿 L1-3 脏值失效保证 | **不做** |
| ~~P0~~ → 重大专项 | v2 断 compat（自有决策核心） | v2 真独立，能独立 A/B | **重写 v2 主体**（≈1000 行 v1 核心的能力要在 v2 重建）；改变 v2 全部行为；需完整 A/B 重测 | 不是 P0 小改动，需单独立项评估 |
| P1 | 删旧内核 5 文件 + 迁 3 个 bench 工具 | 消 2435 行重复、铁律12 违规清零 | bench 需改 import，基线哈希需重验 | P0 完成后 |
| P1 | 浏览器侧牌力改用 evaluation | 铁律12 闭合 | public 模块要能 import Node 侧纯模块，需验证 | P1 |
| P2 | evaluation↔rules 循环拆解 | 数值单向 | 224 例回归 | P2 |
| P2 | >=15 语义函数化 | 阈值集中 | 全局替换 + 双端验证 | P2 |

---

## 五、本轮不动的原因

按你确立的 stepwise 纪律（背景→问题→方案→风险→确认→动手），这是"复盘 + 方案"阶段。
上述每一项都会牵动契约/门禁/双端同步，且 P0 两项会改变行为，必须先确认范围与顺序再动手。

另有一项已列入待办但未开始：**对真人牌局其它可疑决策做系统扫描**（用 v2_mistake_repro
的口径先量化再定缺陷，避免再次出现"观感判断被数据推翻"）。建议放在架构调整之前，
因为架构改动会让复现器口径变化，先扫描能锁定一批基线事实。

---

## 六、需要你确认的两件事

1. 修复顺序（2026-12-11 更正后）：~~P0 styleToTier + 统一默认~~（已撤销）→ **P0 仅 v2 断 compat** → P1 删旧内核 → P2 风格旋钮接口化 + 死代码清理 + 数值收敛。
2. 真人牌局扫描：放在架构改动之前（先锁事实）还是之后（用新架构重扫）？


---

## 七、动手前更正记录（2026-12-11）

用户批准"P0-1 统一默认风格 + 删 styleToTier、P0-2 v2 断 compat"后，
动手前逐条复核，发现 P0-1 的两条前提均不成立，已叫停：

1. **`styleToTier` 是零消费者死代码**：全仓仅 2 处定义、0 处调用；
   `reports/ai-split-design-1210.md:318` 早有结论。删它是 P2 清理，不是 P0 正交化。
2. **双默认风格是刻意安全设计**：`lobby.js:7-17` 明确区分业务默认与清洗默认，
   `check_platform_style.mjs:363-368` J3 门禁锁死"两者必须不同"。
   统一会击穿 L1-3 脏值失效保证，方向与用户真实意图（三轴正交）相反。

**结论**：撤销 P0-1，P0 只保留 v2 断 compat。风格相关的真实耦合
（旋钮唯一消费点在 v1 core、v2 知识层不读旋钮）降级为 P2 接口改造。
本更正发生在任何代码改动之前，工作树未受影响。


## 八、动手前更正记录 2：P0-2 工作量严重低估（2026-12-11）

用户批准"只做 P0-2 v2 断 compat"后，动手前逐条复核，发现我在本报告第 1 节
写的"删掉 compat 桥即可切断，不需要重写知识层"是**错误判断**：

- v2 的知识层默认全关，实际决策 100% 来自 `fallbackDecide`（v1 核心）。
- compat.js 只有一行 re-export，但指向的是 v1 约 1000 行决策主体
  （decision.js:184-590 + ai_mcts.js 680 行）。
- 删桥不等于独立，必须先为 v2 写一个自有决策核心——这是重写 v2 主体，
  会改变 v2 全部出牌行为，远超"P0 小改动"。

**结论**：P0-2 降级为"重大专项"，需单独立项（明确 v2 到底要不要脱离 v1 的搜索核心、
以及脱离后 v2 的"知识驱动"定位如何落地）。本轮不动手。
两次更正（P0-1 撤销、P0-2 降级）都发生在代码改动之前，工作树除本报告外未受影响。
