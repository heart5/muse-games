# MCTS 共享层诊断与拆分方案（2026-12-16，C2 只读分析）

> 用户明确忧虑：「Endgame 做共享底座没问题，但对 MCTS 做共享底座很犹豫、很忧虑」。本报告回应这个忧虑。只读分析，未改任何代码。

## 一、结论先行

1. **忧虑方向对，但要分层**：endgame 解"最少几手出完"是**客观题**（唯一答案），共享合理；MCTS 骨架里混着"怎么想、怎么评价"的**引擎性格**（rollout 档位、收益函数权重、候选种子、硬规则阈值）。
2. **但现状不是铁板一块**：mcts.js 已有大量注入槽（policy/seedCfg/styleKnobs/topK/maxSteps/worlds/budget/beliefWorld），性格参数**大部分已上移**；真正写死在 shared 的性格只有 4 处。
3. **本轮不动 shared/mcts.js 默认行为**：两个 P1 用默认关 flag 修或独立立项，否则 v1/v2 同时变强度，既有 400 对 A/B 失去归因基准。
4. **拆分推荐方案 A**（保留 shared 内核、剩余性格参数上移 opts）；不推荐 B/C（复制两份/工具库化）。

## 二、逐项分类（客观机制 vs 引擎性格）

- **客观机制（共享合理）**：playedCardIds(:55)、unknownPool(:71)、sampleWorld(:92，Fisher-Yates 均匀分牌)、makeRng(:193)、forkWorld(:243)、fastFollow/isWildCard/pickFastestLead/cheapMove(:208-392，已接受 shouldYield 注入)、rollout 骨架(:495)、cardPower 转调(:516)。
- **引擎性格（写死在 shared，应上移）**：① `DEFAULT_ROLLOUT_POLICY='tier2'`(:285)——有 rolloutPolicy 插槽但 v1/v2 都没传，两端都吃 tier2 默认；② `payoff` 收益函数(:461-490)——终局名次映射 100/60/-60/-100 + 手数权重×0.25；③ 硬规则"对手≤3 必压"阈值 3(:600-607)；④ 候选 `topK ?? 5`(:663)。
- 时间预算 `resolveBudgetMs`(:182-191) + Date.now()(:539/702) 属运维/确定性机制；`evalPass` rng 异或(:703) 是纯 bug。

## 三、v1 vs v2 注入对比（都调 decideMCTS）

| 注入项 | v1 | v2 |
|---|---|---|
| policy.decide/decideWithCfg | v1 自己的（decision_base CFG） | v2 自己的（v2/cfg.js + objective.js 快照，零 v1 import）✅ |
| beliefWorld | 有（手牌≤14 且信念可用） | 无 |
| worlds 覆盖 | 无 | GD_V2_WORLDS |
| topK 覆盖 | 无 | GD_V2_TOPK / TOPK_UP |
| seedCfg 覆盖 | GD_SEED_TIER | 无 |
| maxSteps | GD_V1_MAXSTEPS | GD_V2_MAXSTEPS |
| rolloutPolicy | **两端都不传 → 吃 shared tier2 默认** | 同左 |

CFG 层已分家（v1 用 shared/decision_base.js、v2 用 v2/cfg.js，逐字复制数值相同），性格底座已各自独立，只剩 MCTS 内部机制共享。

## 四、拆分方案评估

- **A（推荐）保留 shared 内核 + 性格参数全部上移 opts**：改 mcts.js 约 4 处 + 两端各一张 MCTS profile 默认表；默认值逐字节等价 ⇒ 旧 400 对结论不受影响；签名不变，外部消费者零改动。耦合从"策略耦合"降为"参数注入"。
- **B 复制两份 mcts.js**：耦合最低但 ~715 行×2 重复、P1 bug 修两遍、纯工具分叉，违反积木化。
- **C shared 降为工具库、编排上移各引擎**：耦合最低但工作量最大、几乎必改默认行为、旧结论失效。

## 五、两个 P1 的修法（前提：不动默认）

- **时间预算破坏确定性**（Date.now() 默认 Infinity 安全，仅显式设 `GD_MCTS_TIME_BUDGET` 时漂移）：不拆则仿 endgame 固定节点预算替代墙钟，或让生产恒走 Infinity；注意 `setBudgetOverrideMs` 是 platform/admin_budget.js 依赖的管理钩子。改默认会同时动 v1/v2 ⇒ 默认关 flag 或固定默认值逐字节等价。
- **rng 种子不一致**（evalPass 的 `^ 0x9e3779b9` 让"过"与"出"在不同采样世界比较）：让两者共用同批 world 或同 seed 序列；改默认会同时动 v1/v2 过牌决策 ⇒ 必须默认关 flag 单独立项 400 对。

## 六、推荐与本轮决策

- 推荐**方案 A，分两步**：① 本轮只落诊断结论（本报告）+ 契约定性；② 中期若有强独立性诉求，把 payoff 权重/默认 rollout 档/硬规则阈值/候选 topK 上移到各引擎 profile，shared 永留客观算法工具。
- **本轮明确不动 shared/mcts.js 默认行为**——避免 v1/v2 同时变强度、污染既有 400 对 A/B 基准。
- 一句话：**endgame 共享的是"答案"，MCTS 该共享的是"工具"、不是"性格"**；性格大部分已注入化，剩下的用参数上移隔离，不必复制两份，更不必这轮动默认。

证据：mcts.js:1-13,55-75,92-126,173-202,279-285,304-323,461-514,532-570,576-692,697-715；v1/decision.js:7,147-208；v2/base.js:27-32,171-215；v2/cfg.js:1-35；v2/objective.js:1-16,38-95；foundation/endgame.js:1-22。
