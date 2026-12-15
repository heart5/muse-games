# MCTS 两个 P1 修复收尾（2026-12-16）

> 承接 C2 诊断（reports/mcts-sharing-diagnosis-1216.md）。按主控安排先做两个 P1（各带 flag、默认关、独立 A/B），再做方案 A（性格参数上移）。本轮只改 shared/mcts.js 与治理文件，未碰默认行为，未 commit。

## 一、P1-2：过/出采样世界不一致

- **根因**：`mctsRank`(:540 `makeRng(seed)`) 与 `evalPass`(:703 `makeRng(seed ^ 0x9e3779b9)`) 用不同 rng 种子，`decideMCTS`(:679-687) 在不同采样世界上比较"出牌"与"过牌"收益。
- **修法**：`GD_MCTS_PASS_SAME_WORLD`（默认 0）。关=保留异或种子逐字节等价；开=`mctsRank` 收集本轮 `sampleWorld` 的 worlds 挂到返回数组，`decideMCTS` 传给 `evalPass` 复用同批世界。
- **A/B**：集群 400 对（v1 tier3，7 节点，err=0，58.2s）= 50.0%（400:400），CI[46.5,53.5] 跨 50 → **中性/inconclusive**。
- **裁决**：点估计无收益，**flag 保持默认关，不启用**。修的是比较基准的逻辑瑕疵，棋力中性。

## 二、P1-1：墙钟预算破坏确定性

- **根因**：`resolveBudgetMs` + `Date.now()` deadline（:539/547/551/702/706），`GD_MCTS_TIME_BUDGET=正整数`时同 seed 因负载不同采样世界数不同。前轮实测 4/4 组 BAD。
- **修法**：`GD_MCTS_FIXED_BUDGET`（默认 0）。关=保留墙钟逐字节等价；开=正数预算按 `MS_PER_EVAL=4`（实测 rollout p50 3.6ms 取整）折算为固定 `world×candidate` 评估计数，按计数 break。管理钩子 `setBudgetOverrideMs` 保留且 flag 开仍生效。
- **确定性主验收**：flag 关 `GD_MCTS_TIME_BUDGET=3` → 5/6 BAD（缺陷复现）；flag 开同场景 → **6/6 全绿**。
- **A/B**：集群 400 对（v1 tier4，`GD_MCTS_TIME_BUDGET=16`，--no-selfcheck）= 47.6%（381:419），CI[44.2,51.1] 跨 50 → **中性/inconclusive**。
- **裁决**：点估计略低但未过负门槛，**flag 保持默认关，不启用**。确定性收益只在显式设正数时间预算时体现（当前生产默认 Infinity 本就确定），不值得为无实际收益的改动启用。

## 三、共同纪律与验收

- 两 flag 默认 0 → flag 关均与改前逐字节等价，v1/v2 当前强度不变，既有 400 对 A/B 基准不被污染；v3 走 Python 不受影响。
- 治理：`dsh.experiments.json` +2 条（42 条）、`check_experiments.mjs` AUTHORITATIVE_FLAGS（37 flag）、`dsh.cluster.json` 四块 envPassthrough 手动同步，均 --strict 自洽。
- 门禁：`npm test` 221/221、契约 14/14、L0 模块 16/16、账本自洽；两确定性测试各 6/6（P1-2 flag 开）/5/6 BAD（P1-1 flag 关对照）。
- 改动文件：`engines/shared/mcts.js`（两 flag 不同段共存）、`dsh.experiments.json`、`dsh.cluster.json`、`tools/check_experiments.mjs`，新增 `mcts_pass_world.test.js`、`mcts_time_budget.test.js` 与两份报告。未 commit，未碰生产端口/配置源。

## 四、遗留 / 下一步

- **方案 A（主控安排"再搞 1"）**：C2 诊断推荐的"性格参数上移"——把 shared/mcts.js 写死的 4 处性格参数（payoff 权重、默认 rollout 档 tier2、硬规则对手≤3 阈值、候选 topK 默认 5）改为 opts 注入，各引擎声明自己的 MCTS profile，默认逐字节等价。待主控派会话。
- 两个 P1 flag 保持默认关；如将来生产要设 `GD_MCTS_TIME_BUDGET` 正数，再考虑启用 `GD_MCTS_FIXED_BUDGET`。
- A/B 只测了 v1；v2 走同一共享层但未单独验证，若将来启用 flag 需补 v2 验证。
