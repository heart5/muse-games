# GD_V2_OWNBASE_MCTS A/B（进行中）

- 日期：2026-12-11
- 开关：`GD_V2_OWNBASE_MCTS`（默认 0 = v2 纯启发式底座；1 = 底座注入共享 MCTS）
- 前提：需同时 `GD_V2_OWNBASE=1`（用 v2 自有底座）
- 归属：`games/guandan/engines/v2/base.js` 的 `decideWithMCTS`

## 一、背景

路线 a 完整形态：v2 用自有启发式作策略（seed/rollout），复用 shared/mcts.js 搜索。
此前 `GD_V2_OWNBASE` 重跑显示 v2 纯底座比借 v1 弱 4.4 点（45.6%, p=0.013），
但那次 v2 并未接 MCTS——本实验验证搜索能补回多少。

## 二、实现

- v2/base.js 新增 `decideWithMCTS`：用 v2 的 decide/decideWithCfg 作 policy 注入共享 MCTS。
- v2.js 的 coreDecide：`GD_V2_OWNBASE=1` 且 `GD_V2_OWNBASE_MCTS=1` 且 tier>=4 时走 MCTS。
- 零 v1 依赖（MCTS 来自 engines/shared，非 v1）。
- 验证：reason=`v2-MCTS(mcts-lead)`，决策与纯启发式路径不同。

## 三、A/B 结果

待跑。
