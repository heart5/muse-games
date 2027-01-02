# L0 治理定调：冻结级别重分类与铁律现代化（2026-12-05）

> 总控确认：完全重构语境下，正式下调「绝对冻结」级别。
> 本文件是 L0.1 及后续会话的唯一权威口径，替代散落在旧简报里的「继承不变」表述。
> R4 重构后，所有旧简报已移入 `docs/archive/`；文中对「治理简报 §31」等的引用仅作考古索引。

## 一、定调结论（一句话）

**废止「绝对冻结」，改为「受保护模块 + 声明制」：任何文件都可改，但受保护文件改动必须事前声明、附证据、留回退；铁律按价值重分类，实验方法与生产安全类继续有效，基线必须当前版本重测。**

## 二、冻结级别矩阵

| 级别 | 文件 | 含义 | 改动流程 |
|---|---|---|---|
| P-1 受保护核心 | `games/guandan/foundation/{rng,enumeration,endgame,belief}.js`（L0 客观底座） | 不再"绝不可改"；两引擎共用、对 v1 零 import，是回归价值最高的客观能力底座 | 事前声明"已读，将改" → 评估 v1/v2 双向影响 → 同口径验证 → 更新 L0_CONTRACT |
| P-2 共享服务 | `evaluation.js`、`rules.js`、`identify.js`、`actions.js`、`replay.js`、`capabilities.js`、`game.js`、`tribute.js`、`tools/bc_runtime.mjs`、`engines/index.js`（引擎注册表） | L0 唯一出口，全局转调 | 数值口径逐字等价验证 + identify 67/67；任何量纲变更须全局审计 |
| P-3 普通（引擎文件，不在契约） | `engines/v1/{index,decision,ai_mcts}.js`、`engines/v2.js`、`engines/v2/{base,cfg,situ,compo,role,mlbel,featB35,tempo,topguard,trib}.js`、`engines/v3.js`、`engines/v3_worker.js` | 引擎自有 A/B 门禁负责，不进 L0 契约；v1/v2/v3 独立发展 | 走引擎自有 A/B 门禁；v2 档位表已归 `v2/cfg.js`、客观牌型属性+让权口径已归 `v2/objective.js`（2026-12-14 两次解耦，v2 生产源码对 `shared/decision_base.js` 零 import，改 v1 档位/让权不再影响 v2）；`v2/base.js:191` shouldYield 切 V2 口径 A/B 已判负退役（2026-12-14，等同 fix-yield-bomb 负向方向 46.1%/p=0.028），确认 v1 让权口径是有益配合、维持不变，不再追；两引擎彼此零 import、共享仅 foundation 客观底座 + mcts 搜索积木（策略各引擎注入）⇒ 彻底解耦达成；**v3 潜渊（2026-12-15）**为 guandan-rl 学习型引擎（`engines/v3.js` + `v3_worker.js`，HTTP 调 HCX 常驻决策服务），同样不进契约、走引擎自有门禁（`tools/v3_e2e_check.mjs` 6 用例） |
| P-3 普通 | 其余游戏/工具文件 | 常规开发 | 常规 code review + 门禁 |
| 已删除 | `engines/v3net.js`、`tools/arena.mjs`、`tools/tier_arena.mjs`、`tools/legacy/ai_legacy.js` | R2/R3 重构移除 | 仅存于 tag `legacy/pre-genesis`；禁止复活 |

> 引擎解耦重构后，L0 契约缩为 **14 个文件 = 原底座 10 项 + foundation 客观能力 4 项**，只锁基础设施
> （`node tools/check_contract.mjs` 双端须 14/14）。v1/v2/v3 引擎文件已全部移出契约，由引擎自有 A/B 门禁负责。新增 L0 模块请同步纳入契约。

**旧表述作废**：`ai_mcts.js 冻结，绝不可改`、`ai.js/belief.js/endgame.js 本轮不改`——这些是特定阶段的施工约束，不是永久架构定律。L0-finish 报告中的表述仅描述当期施工范围，不代表后续禁令。

## 三、铁律重分类（保留 / 升级 / 废止）

| 编号 | 旧表述 | 处置 | 新口径 |
|---|---|---|---|
| 1 | 不改 ai_mcts；共享文件改前声明 | **升级** | 受保护模块声明制（见上矩阵）；"不改"改为"声明+证据+回退" |
| 2 | ≥400 局；120±10、240±5 | **保留** | 统计纪律不变 |
| 3 | 同档碰撞隔离单变量 | **保留** | 实验方法不变 |
| 4 | 没有行为数据不写规则 | **保留** | 不变 |
| 5 | E2E 只打隔离实例，不碰生产域名 | **保留** | 与部署流程合并 |
| 6 | 重启生产前查未完成对局 | **保留** | 不变 |
| 7 | 空对照 ~50% 先行 | **保留** | 不变 |
| 8 | 实战 arena 胜率唯一最终判据 | **保留** | 不变 |
| 9 | 配对镜像归属自检 A@B/B@A 互补 | **保留** | L0 已把判据固化进 eval_core/baseline |
| 10 | 强度不侵入决策（三轴解耦） | **保留** | L1 前置约束，L0 先把能力定义成数据 |
| 11 | 胜率门禁必须在当前版本重测 | **升级** | 基线 Artifact 化：baseline.json 固化口径+hash+权威值，baseline.mjs 断言，漂移即失败；**并须附带确定性自检证据（见下）** |

**新增铁律 12（本期）**：L0 共享服务的数值口径唯一出口是 evaluation.js；任何脚本/工具/引擎不得内联牌力数值字面量（legacy 归档除外）。
**新增铁律 13（本期）**：受保护模块的改动必须同步更新 L0_CONTRACT.json 的 hash，否则契约检查失败。

**新增铁律 15（2026-12-16，结构性修复与棋力实验分流）**：
- **默认逐字节等价的改动属"结构性修复"，不算棋力实验、无需新 A/B**，但必须附"改动前快照 + deepEqual/逐字节等价证据"（不传 profile、传 shared 默认、传各引擎 profile 多路径输出全等）；**若触及 P-1 共享层，仍须走事前声明 + `npm run test:full`**。典型：本轮 `GD_ENDGAME_SUIT_KEY` 默认关逐字节等价、MCTS 方案 A（性格参数上移 profile）默认等价、两个 P1 带 flag 默认关（见 §11.3 与 `reports/{endgame-suit-key-c1-1216,mcts-p1-pair-closeout-1216,mcts-profile-planA-1216}.md`）。
- **P-1 共享层的行为改动必须 A/B**（信念层重构先过 400 对中性 A/B 才上线，见 `reports/l1-belief-refactor-1215.md` §五）；只有"默认等价的结构性修复"可免新 A/B，二者不可混为一谈。

## 四、契约机制（把铁律变成机器门禁）

- `games/guandan/L0_CONTRACT.json`：登记受保护模块 + 共享服务的当前 SHA-256、级别、允许变更条件。
- `tools/check_contract.mjs`：`node tools/check_contract.mjs [--json]`；比对当前文件 hash 与契约，不一致返回非 0 并列出差异。开发库与生产库均须通过。
- 基线卡 `data/baseline.json`（不入库生产 data/，仅开发库 docs/ 或专用目录）：固化 tier3/5、games、seed 公式、mctsBudget=1e9、权威胜率 45.7%±5、代码 hash、测量日期；baseline.mjs 读取并断言。
- 回退路径：任何受保护文件改动失败，用 `git checkout HEAD~1 -- <file>` 或部署前 tar 备份恢复；生产库用 `git reset --hard <前一次 HEAD>`。

## 五、边界

- 本定调不授权任何 L1/L2 实现；只调整治理口径与 L0 自身的基础设施。
- 历史报告（L0a/L0b/L0finish）里的"不改/冻结"措辞按其当期施工范围理解，不作废其事实记录。

## 六、R0–R5 重构结果（2026-12-05）

| 期 | 内容 | 结果 |
|---|---|---|
| R0 | 双端 git 同源 | genesis `397c10b`；旧历史在 tag `legacy/pre-genesis` |
| R1 | 铁律 12 全覆盖 | `ai_mcts.cardPower` + 5 个 B 线脚本转调 evaluation；224 例零差异 |
| R2 | 去历史包袱 | 删 v3net / arena legacy / ai_legacy / 74 个 bak / 废弃模型 / 运行时 PID |
| R3 | 收敛跑分入口 | 权威入口 = `cluster.mjs` + `baseline.mjs`；删 arena/tier_arena |
| R4 | 文档瘦身 | 8 份旧简报入 `docs/archive/`；当前权威 4 份 |
| R5 | 全门禁 | identify 58/58、契约 19/19、模块自检 16/16、基线 44.2%(dev)/47.5%(prod) |

**日常三条命令**：
```bash
node tools/check_contract.mjs        # 契约 14/14
node tools/check_l0_modules.mjs      # L0 模块自检 16/16（含 identify 67/67）
node tools/baseline.mjs --games 120  # 确定性基线 + 权威值断言
```

## 七、rollout 中立性决策（2026-12-06，L1-2a 定档）

**决策：MCTS rollout 的模拟策略（`ai_mcts.js` 的 `greedyMove`）不消费风格旋钮，固定 tier2/3。**

理由：
- rollout 模拟的是**四家出牌**（含对手），是世界模拟器，不是"我"的决策。
- 让风格污染 rollout = 假设对手也跟我一样激进/保守，这是**对手模型假设**，不是风格。
- 保持中立 = 模拟器只回答"这个局面下大概会发生什么"，风格只作用于"我"的候选评估。
- 后果可控：风格影响候选启发式（`heuristicDecide(game, seat, 3, styleKnobs)`），
  已由 L1-2 接通；rollout 中立性是刻意设计，不是遗漏。

**何时应重新考虑（触发条件，任一满足则单独 A/B 验证）**：
1. L1-4 校准出的 aggressive/conservative 与 balanced 差异过大（如胜率差 >10 点）；
2. 对局回放显示风格在与"对手也同风格"假设下明显更优；
3. 引入真人对手数据后发现 rollout 中立性导致风格失效。

验证要求：若改，必须 ≥400 局配对镜像 + 空对照 + 归属自检，并与当前基线对照。

## 八、铁律 11 升级：确定性自检（2026-12-06，L1-2b 补漏）

### 补的是什么洞

L0 全程宣称「确定性基线、同 seed 可复现」，`baseline.mjs` 也确实稳定出 47.5%。
但 2026-12-06 实测发现：**同 seed 连跑两次，12/12 局结果不同，连胜负都翻转**。
根因是决策路径读墙上时钟——机器忙闲成了隐式决策输入：

| 文件 | 原问题 |
|---|---|
| `endgame.js` | 残局求解按 `Date.now()` 卡 50ms 超时 |
| `belief.js` | ESS 重采样带「本轮 <5ms」时钟闸门 |
| `ai_mcts.js` | `timeBudgetMs` 让同 seed 随负载漂移 |

`arena_core.mjs` 只关了第三处（`mctsBudget=1e9`），前两处一直没修。
**L0 期间的基线数字是「碰巧稳定」，不是「必然稳定」。**

**规则漏洞在哪**：铁律 11 只要求「在当前版本重测胜率」，把**数字**固化了（baseline.json），
却没固化**复现性本身**。数字稳定 ≠ 过程确定——47.5% 可能只是同一时刻同一负载下的巧合。

### 新要求（强制）

**任何基线出数，必须同时提供「同 seed 连跑两次逐字节一致」的机器证据。**

```bash
node tools/check_determinism.mjs        # 12 组，本机实测 ≈78s
node tools/check_determinism.mjs --groups 30   # 大改动时加样本
```

**与 `npm test` 的分工（2026-12-08 定档）**：确定性门禁因耗时 ≈78s，
不进默认 `npm test`，改由 `npm run test:full` 承载。具体：

```bash
npm test         # 单测 + 契约(14/14) + L0 模块(16/16)，≈1.2s，日常必跑
npm run test:full  # 在 npm test 基础上追加确定性 12/12，改 P-1 文件后必跑
```

> 改 P-1 受保护文件（`foundation/{rng,enumeration,endgame,belief}.js`）走完事前声明+A/B 后，
> 提交前**必须**跑 `npm run test:full`，不能只跑 `npm test`。

判定口径：对每组 `(seed, tiers)` 跑两遍完整对局，逐字节比较
`winner / steps / history(座位+动作+牌+info) / 各家剩余手牌 / 阶段 / 结果`。
任一组不一致即 FAIL（退出码 1）。覆盖 naive / 启发式 / MCTS+信念 / 混合档四条路径。

### 反向验证（证明门禁不是摆设）

自检脚本本身必须能抓出问题：注入 `Date.now()` 到残局预算后重跑，
结果 **6/12 组失败** —— 证明它真的能检出时钟依赖，而不是永远绿灯。
改动该脚本后应重做一次同样的注入测试。

### 新增禁令（铁律 12 的姊妹条）

**决策路径禁止读墙上时钟**（`Date.now()` / `performance.now()`）参与任何判定分支。
允许保留的场景：仅用于统计/日志（如 `out.ms = Date.now()-t0`），结果不参与决策。
需要时间预算兜底时，用**显式env开关**（如 `GD_MCTS_TIME_BUDGET=1`）且默认关闭，
并承认「开启后放弃确定性」。

### 与 handoff 的关系

`docs/L1-HANDOFF.md` §5「确定性红线」是本节的操作版（含 `structuredClone` 坑、
全局探针漂移、跨局比较方法）；本节是规则来源。两者不一致时以本节为准。

---

## 九、风格轴语义定档：「建议中立」的边界（2026-12-06，L1-3 系列收官）

### 为什么需要单独立一节

L1-3 立项时的核心设计决定是「**建议永远中立**」：给真人玩家看的推荐不受房间 AI 风格影响，
理由是「不能把 AI 的性格强加给人类玩家」。L1-3c 用户裁决打开一个例外口子——
托管开关开时，建议改为按房间风格计算。**这不是 bug 修复的副作用，是主动的设计变更。**
若不落纸，后人看到代码会以为中立原则被违反了。

### 现行语义（四种情形，不可合并）

| 场景 | 决策调用 | 受风格影响 | 理由 |
|---|---|---|---|
| 真人回合建议，托管开关**关**（默认） | `decideWith(engine, g, seat, 5)` | **否** | 给玩家的最佳参考，不该带 AI 偏好 |
| 真人回合建议，托管开关**开** | `decideWithAxes(engine, g, seat, 5, style)` | **是** | 房主显式开启 = 同意此时托管代表房间 AI 落子 |
| `analyzeFor`（算牌/最佳参考） | `decideWith(engineId, game, seat, 5)` | **否**（恒中立） | 纯工具性质，任何情形都不带风格 |
| AI 座位自己行棋 | `decideWithAxes(engine, game, seat, tier, seatStyle)` | **是** | 这是 AI 自己的性格 |

### 两条不变量

1. **界面亮着的牌 === 托管真正打出的牌。**
   `turnSuggestion` 一经生成就是托管执行的那一手，`runTurnTimer` **绝不二次计算**。
   （L1-3 曾违反此条：界面亮 A/B/C、实际打出 D/E。L1-3c 已修并加 K2/K5 断言。）

2. **默认路径必须中立。** 托管开关默认 `false`；开关关时全链路（建议 + 托管 + 算牌）
   都不读风格。任何把默认值改成 `true` 的改动，都等同于改变线上行为，需走完整门禁。

### 两个默认值必须不同（刻意，不可"统一"）

| 常量 | 值 | 语义 | 位置 |
|---|---|---|---|
| `DEFAULT_STYLE` | `balanced` | **脏值/未知值的清洗目标**：必须中立 | `games/guandan/capabilities.js`（内核，P-2） |
| `DEFAULT_ROOM_STYLE` | `aggressive` | **用户没选过时的房间默认**：业务选择 | `platform/lobby.js`（平台层） |

看起来像"不一致"，实为刻意分离：若把内核那一个也改成 `aggressive`，L1-4 填值后**一个客户端脏数据
就能让 AI 悄悄变激进**，L1-3 建立的"脏值一律失效"保证即被击穿。
`tools/check_platform_style.mjs` 的 **J3** 断言两者必须不同——有人为了"统一"改成都一样，立刻 FAIL。

### 前端默认值同源

前端不得硬编码风格默认值。`publicState` 的**四个分支**都下发 `defaultStyle: DEFAULT_ROOM_STYLE`，
前端取「服务端下发 → 本地缓存 → 显式命名兜底常量」，正常路径永远走服务端值。
（L1-3c 前前端写死 `'aggressive'`，与平台层巧合一致；任一边改动即分叉。）

### 与 L1-4 的关系（风险预告）

L1-4 把 `aggressive` / `conservative` 从空集填成真实旋钮值后：

- 上表四种情形的「受风格影响」列**第一次真正生效**，前三种的差异才可被观察到；
- `check_style_axes` 的 A 组（空占位断言）与 `check_platform_style` 的若干「空集 ⇒ 等价」类断言需同步改写；
- 托管开关开启的路径将**第一次产生与中立建议不同的牌**，E2E 必须真跑一局覆盖该路径。

---

## 十、L1-4 阶段定档（2026-12-06）

> 一句话：**L1-4 分两步收官——先证成"为什么不能直接填"（数据缺字段 → 拒绝猜值），
> 建成零副作用采集链路并修掉跨档位缺陷；后用 362 条真人配对样本填成 conservative
> （`bombFloor:0.8, noise:0.16`），aggressive 仍空（数据不足，拒绝猜值）。**
> 技术细节见 `guandan-l1-archive.md`，本节只定口径。

### 10.0 两个阶段（2026-12-07 总控复核定档）

| 阶段 | 提交 | 结论 |
|---|---|---|
| L1-4a 基建 | `f83a7b1` / `0cf9f6f` / `e259ddf` | 数据受阻证成（`L1-4_BLOCKED_DATA`）、跨档位缺陷修复、采集链路建成 |
| L1-4b 填值 | `c3b5531` / `e7ac951` | 用真人配对样本填成 **conservative**；aggressive 仍空 |

**conservative 填值（`e7ac951`，唯一线上行为变更）**：
- 数据来源：prod 7001 实采 362 条配对样本 / 22 局（tier2/v2，四家手牌齐全）。
- `bombFloor:0.8`——吻合率单调递增（0.1→33.1% … 0.8→43.6%），McNemar 16:1 p<0.05，A/B 强度中性。
- `noise:0.16`——吻合率单调递减（0.6→35.1% … 0→41.7%），McNemar 25:8 p<0.05，A/B 变强（可接受）。
- `blockAt`/`thrift` 无信号、`teamplay` tier2 默认已最优 → 不动。仅覆盖 2 个旋钮，宁少勿多。
- balanced 恒等 `{}` 未动；aggressive 仍空（数据不足，拒绝猜值）。

**关于 40 局 baseline FAIL 的裁定**：填值后首跑 40 局 52.5%（偏差 6.8 FAIL）。经同批 seed 对照证实
为**种子批次偏斜**：同批旧行为（`GD_SEED_TIER=3`）40 局 55.0%（偏差 9.3 FAIL）、120 局 40.0%（FAIL），
new 行为 120 局 40.8%（偏差 4.9 PASS）。即该批 seed 下改不改都 FAIL，新行为反而更接近权威值。
权威值 45.7%±5 **未修改**、窗口未放松。日后 40 局偶发 FAIL 须先做同批 seed 新旧对照再下结论。

### 10.1 本次判定的三个结论

1. **L1-4 主体（填值）受阻于数据，不是受阻于能力。**
   四类错牌数据（570/99/699/219）齐全，但**缺 AI 候选集、缺人类选择、缺档位标签**，
   吻合率不可算。按铁律 4「没有行为数据不写规则」，**拒绝猜值**，状态记 `L1-4_BLOCKED_DATA`。

2. **跨档位缺陷已修复并上线（`f83a7b1`）。**
   MCTS 候选启发式原先硬编码 tier3，导致 tier4/5 的 CFG 差异被静默丢弃。
   改为按真实档位取 seedCfg。配对镜像 A/B：tier4 50.0%（400:400）、tier5 49.6%（397:403），
   差异率 36.7%/39.7% —— **强度中性的等价修复**，符合 §28 正交性判据。

3. **采集链路已建成并上线（`0cf9f6f`）。**
   采集端纯记录（绝不调用决策函数），离线用隔离子进程扫描。已验证开/关采集决策序列完全一致。

### 10.2 新增铁律 14（本期）

**任何"对照/扫描/重算"逻辑不得插入线上对局决策路径。**
所有多方案对比必须在进程外（独立进程/独立对局）完成。
理由：本轮实测在线旋钮扫描导致整局 5 局中 4 局决策全变——决策产生的副作用（信念、探针、缓存）
无法用 RNG 游标回退，会在真人局上造成不可控行为漂移。此即 handoff §5「全局探针」铁律的强化形态。

### 10.3 采集数据的使用纪律

- 采集样本仅用于**离线校准**，不得回灌生产决策路径。
- 每个旋钮/档位需 **≥200 个配对样本**才允许给出候选值。
- 候选值**只能取自 CFG 实测值**（禁止凭直觉扩网格）。
- 校准基线必须**同口径**：基线用与候选相同的档位 CFG + 空覆盖重算；
  跨档位建议（如 tier5 建议 vs tier2 候选）只能单列参考，**不得参与 Δ 计算**。

### 10.4 当前部署事实（2026-12-07 复核，可核对）

| 项 | 值 |
|---|---|
| dev/prod HEAD | `e7ac951a320690615f99958c7899fcee0c2656ce`（双端同 hash，TREE 一致） |
| prod 采集开关 | `GD_CAPTURE_STYLE=1`（drop-in，可单独撤销） |
| 采集落盘 | `/home/baiyefeng/style-capture.jsonl`（独立文件，不碰 DB） |
| 三风格行为 | **conservative ≠ balanced**；aggressive = balanced（仍空占位）。balanced 恒等 `{}` 未动 |
| baseline 权威值 | 45.7%±5，**未修改**；窗口未放松 |
| 门禁 | 契约 14/14、模块 16/16、确定性 12/12、平台 79/79、风格轴 29/29 |
| 进程 | 7001 生产 01:39:55 启动（晚于 01:36:52 提交）；**7002 测试仍是 21:26 旧进程，验证保守风格前须先重启** |

---

## 十一、实验开关准入与退役规范（2026-12-08，P1 收尾任务⑩）

> 架构审计结论「A 还债，B 立规」：不回头搬已内联的 14+ 个开关（改动大、风险高），
> 但从现在起对**新引入**的任何 `GD_*` 开关立准入+退役规则，避免继续在代码里散堆。
> 本规范仅约束**新增开关**，历史存量开关按退役规则自然淘汰。

### 11.1 准入规则（新开关必须同时满足三条）

**(a) 报告登记**：任何生产决策路径新增 `GD_*` 开关，必须在对应阶段报告里登记四项：
- 开关全名（`GD_*`，大写+下划线）
- 默认值（`'0'` / `'1'` / 具体参数值）
- 归属模块（哪个文件/引擎层读这个开关）
- 实验目的（一句话：要验证什么假设）

**(b) 默认行为零变化**：默认值必须保证**生产行为与改动前逐字节一致**。
开关默认 `'0'` 时，代码路径不得因开关存在而走任何新分支；开关默认 `'1'` 时同理——
`arena_core.mjs` 的空对照（两组都设默认值）胜率必须恰好 ≈50%。

**(c) 逐决策动态读取**：开关值必须在**每次决策调用时**读 `process.env`，禁止用模块级
`const` 缓存。`arena_core.mjs` 逐局切换 `process.env[flag]`，如果模块加载时已缓存为常量，
A/B 两组会静默读到同一个值，实验彻底失效且无人察觉。

```js
// ✅ 正确：决策函数内部每次动态读
function decide(game, seat, tier) {
  if (process.env.GD_NEW_FEATURE === '1') { ... }
  ...
}

// ❌ 禁止：模块加载时缓存一次
const NEW_FEATURE = process.env.GD_NEW_FEATURE === '1';
function decide(game, seat, tier) {
  if (NEW_FEATURE) { ... }  // arena_core 切 env 也没用
  ...
}
```

### 11.2 退役规则（结论落纸后限时清理）

A/B 判定为**中性**（胜率落在基线 ±3.5 带内）或**负收益**的开关，必须在结论报告落纸后
**1 个迭代内**执行三清理：
1. 删代码里所有 `if (process.env.GD_X === '1')` 分支及配套旧/新实现
2. 删开关名（报告登记里标「已退役」）
3. 受保护文件改动同步更新 `L0_CONTRACT.json` 哈希

**禁止**长期以「默认关保留研究」形态留在生产路径。负收益开关如 `GD_BOMB_TIMING`（实测
45.4%/240 局，已判负）属于历史存量，按本规范下一轮次退役。

唯一例外：退役后结论被推翻需重新实验，可报告重启准入。

### 11.3 实验开关清单（2026-12-08 首扫，2026-12-16 MCTS/治理收尾统一口径）

> 来源：`grep -rhoP 'GD_[A-Z0-9_]+' --include='*.js' --include='*.mjs' . | sort -u`
> 排除工具脚本占位符 `GD_X` 和一次性工具开关。**数字口径（以此为准，不再沿用旧自述）**：
> - 下表首扫为 2026-12-08 的 **20 组**（C1~C4 合并成 1 组行），随阶段推进持续增补与退役；
> - 门禁 `tools/check_experiments.mjs` 的权威清单 `AUTHORITATIVE_FLAGS` 现为 **44 个独立 flag**
>   （含 C1~C4 四个独立 flag、EG_MAX4，以及本轮新增的 `GD_ENDGAME_SUIT_KEY`/`GD_MCTS_PASS_SAME_WORLD`/`GD_MCTS_FIXED_BUDGET`/`GD_V3_HISTORY`/`GD_V3_FUSE` 与本轮前已入列的 `GD_MCTS_LEAD_TOPK`）；2026-12-28 再补 `GD_V3_L0_POST`（C1 原采纳后默认开，真 ON/OFF 复核中性待用户决定）、2026-12-29 再补 `GD_V3_TRIBUTE_REUSE`（C4 统计中性但用户决定生产默认开）与 `GD_V3_OVERBOMB_SUPPRESS`（E5 非收官过炸弹抑制，A/B 47.9% 中性略负、默认关不部署）、2027-01-03 再补 `GD_V3_STEAL_PARTNER_SUPPRESS`（P1 非炸压队友抑制，A/B 48.8% 中性略负、默认关不部署）；
> - 账本 `dsh.experiments.json` 共 **49 条**（38 active + 11 retired），其中 5 个为清单外补充登记
>   （`GD_V2_WORLDS`/`GD_STYLE_ROLLOUT`/`GD_MCTS_BLOCK_AT`/`GD_V2_YIELD_V2`/`GD_MCTS_TRIBUTE_PINS`，门禁 NOTE 提示）。
> 旧文档/脚本里的「22 flag / 23 组 / 25 flag / 33 flag / 34 flag / 39 条 / 42 条」均为不同阶段自述，已统一到上述实测值。
> 本文件为治理规则的单一来源；**新增/退役 flag 的登记状态以 `dsh.experiments.json` 为单一来源**（本表只指向、不复制全文）。
> 位置列为 2026-12-08 扫描时的路径；引擎解耦重构（2026-12-10）后生产路径已改指
> `engines/v1/decision.js`（GD_SEED_TIER/GD_STYLE_DEBUG）、`engines/v1/ai_mcts.js`（GD_MCTS_TIME_BUDGET）、
> `engines/v1/index.js`（GD_V1_TRIBUTE）、`foundation/endgame.js`（GD_EG_NODE_BUDGET）；
> 表中旧 `ai.js`/`endgame.js`/`engines/v1.js`/`ai_mcts.js` 为**重构前路径**（文件保留供历史基准，仍有相同开关）。

| 分类 | 开关名 | 默认 | 位置 | 说明 |
|---|---|---|---|---|
| **已退役（2026-12-09 A4）** | `GD_ROLLOUT_MULTI` | — | 已删（c2acea3） | 中性 50.0%/400 对；三清理完成，见 `dsh.experiments.json` |
| | `GD_BOMB_TIMING` | — | 已删（c2acea3） | 负收益 45.4%/240 局；三清理完成（工具默认名/透传已清），见 `dsh.experiments.json` |
| | `GD_EG_MAX4` | — | 已回退（P1-stageC，无 commit） | 中性 49.0%（392:408，p=0.572）；三清理完成，见 `dsh.experiments.json` |
| | `GD_STYLE_ROLLOUT` | — | 已删（回退至 `1e87ea3`） | C 阶段中性 49.4%（395:405，CI[45.9,52.8]）；2026-12-14 三清理完成（引擎逐字节回退 + 账本 retired + flag 移出透传），见 `reports/cstyle-styled-rollout-1213.md` §7 |
| | `GD_V2_EG2` | — | 已删（P-1 `endgame.js` 本体同删） | 2026-12-14 复验负向坐实 38.8%（310:490，CI[35.4,42.1]，与历史 §27 38.5% 复现）；用户拍板连 P-1 本体一起删 + 契约哈希更新至 `ad7e6c53`；三清理完成，见 `reports/eg2-adversarial-recheck-1214.md` |
| | `GD_BELIEF_ESS` | — | 已回退（P-1 `belief.js` 逐字节还原 `b8a7baeb`） | 2026-12-14 中性 51.4%（411:389，CI[47.9,54.8] 跨 50%）；三清理完成（代码/契约/账本/配置），默认保持 0.25，见 `reports/belief-ess-1214.md` |
| **活跃研究** | `GD_SEED_TIER` | 无（读 `'3'` 回退） | `ai.js:442` | 种子档位覆盖，A/B 配对基线 |
| | `GD_V1_TRIBUTE` | `'0'` | `tribute.js` / `engines/v1.js:52` | 还贡策略配对验证 |
| | `GD_V2_COMPO` | `'0'` | `engines/v2.js:37` | v2 B 线第三层总开关 |
| | `GD_V2_ROLE` | `'0'` | `engines/v2.js:37` | v2 B 线第四层总开关 |
| | `GD_V2_MLBEL` | `'0'` | `engines/v2/mlbel.js:62` | v2 B 线第五层 ML 信念跟牌 |
| | `GD_V2_MLBEL_PMIN` | `0.3` | `engines/v2/mlbel.js:65` | ML 信念阈值参数 |
| | `GD_V2_ROLE_NARROW` | `'0'` | `engines/v2/role.js:60` | R1narrow 收窄实验 |
| | `GD_V2_C1`–`GD_V2_C4` | 全开（`!== '0'`） | `engines/v2/compo.js:17–20` | 心法四条逐条消融 |
| | `GD_MCTS_LEAD_TOPK` | `0`（不剪枝，逐字节等价） | `engines/shared/mcts.js` | 领出候选剪枝旋钮（A 路径，K=12 命中全量最优 92.5%；`reports/v2-lead-topk-cap-1215.md`，账本 active） |
| | `GD_ENDGAME_SUIT_KEY` | `'0'`（旧行为逐字节等价） | `games/guandan/foundation/endgame.js` | 残局 handKey 花色串键修复（C1，客观题结构性修复、默认等价免新 A/B，须快照/deepEqual 证据；`reports/endgame-suit-key-c1-1216.md`，账本 active） |
| | `GD_MCTS_PASS_SAME_WORLD` | `'0'`（异或种子旧行为逐字节等价） | `engines/shared/mcts.js` | P1-2 过/出同世界比较修复；400 对 50.0%（400:400）中性/inconclusive、默认关不启用（`reports/mcts-pass-world-p1-1216.md`，账本 active） |
| | `GD_MCTS_FIXED_BUDGET` | `'0'`（旧行为逐字节等价） | `engines/shared/mcts.js` | P1-1 墙钟预算破坏确定性修复；400 对中性/inconclusive、默认关不启用（`reports/mcts-time-budget-p1-1216.md`，账本 active） |
| | `GD_V3_HISTORY` | `'1'`（**默认开**；`=0` 显式关闭回空历史等价） | `engines/v3.js` | v3 潜渊阶段2：`gameToPayload` 追加 history/played/lastPlayer/passes/finished 喂给 RL；400 对 v3@v1 92.3%（369:31，CI[89.6,94.9]）采纳（`reports/v3-stage2-ab-result-1216.md`，账本 active） |
| | `GD_V3_L0_POST` | `'1'`（**生产默认开，待用户决定是否回退**；`=0` 显式关闭回逐字节等价旧路径） | `engines/v3.js` | C1 · v3 纳管 B3 L0 候选复评（P0/P1/P2，per-decision）；真 ON/OFF 400 对 `v3@v3` 49.25%（394:406，CI[45.80,52.71]，err=0）中性略负，原 89.75% 是 v3+C1 vs v2 无 OFF 臂非开关证据，结论 `reports/c1-l0-post-onoff-reeval-20261229.md`（账本 active，生产暂不动） |
| | `GD_V3_TRIBUTE_REUSE` | `'1'`（**生产默认开**，用户 2026-12-29 决定；`=0` 显式关闭回旧路径） | `engines/v3.js` | C4 · v3 还贡接入共享三原则/双模式策略（`decideTributeFor(...,true)`，与 v2 同一实现；per-decision 读取、零时钟；进贡语义不变）；修死开关与对打台真贡还后，400 对 `v3@v3` 镜像重测 51.5%（412:388，CI95[48.04,54.95]，err=0）统计判中性，但用户按机制判断还得好对整体牌局有助益、效应不会明显，明确要求开开关部署生产，结论 `reports/c4-tribute-ab-reeval-20261229.md`（旧 49.9% 评估无效仅留反例；账本 active） |
| | `GD_V3_OVERBOMB_SUPPRESS` | `'0'`（**默认关**，未部署；仅 `=1` 显式开启） | `engines/v3.js` | E5 · v3 非收官过炸弹抑制（postprocessL0 P2 之后 P3，per-decision、零时钟）：post-C4 真人对局 652 手 6/652=0.92% 有非炸可压却甩炸弹，flag=1 时在非领出、非一把走完、`oppMin>2` 且 `isBombPlay(mv)` 下枚举 `canBeat` 非炸弹替代并改出；依据 `reports/realgame-audit-20261229.md` §3/§4；400 对 `v3@v3` 真 ON/OFF 镜像 A/B 383:417=47.9%（CI95[44.43,51.34]，err=0）统计中性略负、未达正向门槛，维持默认关不部署生产，结论 `reports/e5-overbomb-suppress-ab-20261230.md`（账本 active，留负/中性证据） |
| | `GD_V3_STEAL_PARTNER_SUPPRESS` | `'0'`（**默认关**，未部署；仅 `=1` 显式开启） | `engines/v3.js` | P1 · v3 非炸压活跃队友抑制（postprocessL0 P2/P3 之后，per-decision、零时钟）：真人对局 m147–164 / 1098 AI 决策 15 例=1.37% 非炸压活跃队友（C1 P1 只拦炸弹）；flag=1 且队友领出、队友剩牌>0、`oppMin>2`、非炸弹跟牌、非一把走完 → pass（`v3L0Post='yield-partner-nonbomb'`）；依据 `reports/realgame-audit-20270103.md` §3；400 对 `v3@v3` 真 ON/OFF A/B 390:410=48.8%（CI95[45.30,52.21]，err=0）统计中性略负、未达正向门槛，维持默认关不部署，结论 `reports/p1-steal-partner-suppress-ab-20270103.md` |
| | `GD_V3_FUSE` | `'1'`（**默认开**；`=0` 显式关闭回每次硬试 6s） | `engines/v3.js` | A4 配套（2026-12-17）：v3 决策服务故障熔断器（连续 2 次传输失败→快速回退 v2，每 10 次半开探测；纯计数零时钟） |
| **诊断兜底** | `GD_STYLE_DEBUG` | `'0'` | `ai.js:63` | 风格调试日志 |
| | `GD_EG_NODE_BUDGET` | `6000` | `endgame.js:27` | 残局节点预算覆盖（测试调参） |
| | `GD_CAPTURE_STYLE` | `'0'` | `platform/style_capture.js:23` | L1-4 风格采集链路，prod 已开 |
| | `GD_CAPTURE_FILE` | `/tmp/style-capture.jsonl` | `platform/style_capture.js:24` | 采集文件路径 |
| | `GD_SLOW_OP_MS` | `500` | `platform/ws.js:137` | 慢操作打点阈值 |
| | `GD_TRACE` | 无 | `tools/trace_decisions.mjs:8` | 决策追踪工具（离线） |
| **机制必需** | `GD_MCTS_TIME_BUDGET` | `'0'` | `ai_mcts.js:163` | 时间预算回退（放弃确定性的生产兜底） |
| | `GD_CLUSTER_LAN` | 默认同 WiFi 路径 | `tools/cluster.mjs:46` | 集群调度路由（非决策路径） |

**分类说明（口径：下表为 2026-12-08 首扫分类；实际账本状态以 `dsh.experiments.json` 为准）**：
- 首扫表内分类：已退役 3 条（`GD_ROLLOUT_MULTI` 中性 / `GD_BOMB_TIMING` 负收益 / `GD_EG_MAX4` 中性，2026-12-09 A4 三清理完成）、活跃研究 13 开关 + 4 子开关 = 17 条、诊断兜底 6 条、机制必需 2 条。
- 后续批次（2026-12-10～12-29）陆续新增/退役后，**账本实际为 50 条 = 39 active + 11 retired**（门禁 `--list` 可查）。active 中含新增研究（`GD_MCTS_LEAD_TOPK`、`GD_ENDGAME_SUIT_KEY`、`GD_MCTS_PASS_SAME_WORLD`、`GD_MCTS_FIXED_BUDGET`、`GD_V3_HISTORY`、`GD_V3_FUSE`、`GD_V3_L0_POST`、`GD_V3_TRIBUTE_REUSE`、`GD_V3_OVERBOMB_SUPPRESS` 等）与诊断/机制型项；retired 11 条均按 §11.2 三清理、结论与证据见账本 `evidence` 字段。
- `dsh-cluster` 源头 `config/tasks.json` 已清 4 个 retired flag、补 `GD_MCTS_LEAD_TOPK`；生成物 `dsh.cluster.json` 已同步（含本轮 2 个新 flag 手动加）。flag 登记状态以账本与权威清单为准，本表不复制全文。
- 新增生产 env（`GD_DECIDE_*` v3 连接配置、`GD_MCTS_ADMIN*` 本地管理钩子）属**非实验配置**，不进账本，由 `check_experiments.mjs` 反向扫描白名单排除，不占上述分类数。
