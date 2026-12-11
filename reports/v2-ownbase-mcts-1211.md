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

## 三、A/B 结果（2026-12-11）

集群 7 节点，400 对 = 800 局，tier4，**4493.9s（75 分钟）**，err=0：

```
GD_V2_OWNBASE_MCTS=1 队 vs 0 队 | 开启方胜率 53.4% (427:373)
95%CI [49.9, 56.8]，z=1.91，p=0.056 —— 接近显著，方向明确正向
```

## 四、结论

1. **强度链条**（两轮 400 对 tier4 A/B，err=0）：
   - v2 纯自有底座 vs 借 v1：45.6%（弱 4.4 点，p=0.013）
   - v2+MCTS vs v2 纯底座：53.4%（强 3.4 点，p=0.056）
   - 粗略合成：v2+MCTS 相对 v1 ≈ 48.6%，差距从 4.4 点缩到约 1.4 点。
2. **路线 a 的目标达成**：v2 用自有启发式 + 共享 MCTS，零 v1 依赖，强度接近 v1。
3. **速度代价**：MCTS 注入后单轮从约 16 分钟涨到 75 分钟（约 4.7×），
   原因是 v2 底座的 estimateHands 在 rollout 里调用更重。这是启用前需权衡的运行成本。

## 五、待定

- 是否启用 `GD_V2_OWNBASE_MCTS`（默认 0）需用户拍板；
- 可考虑优化 v2 底座的 rollout 开销（缓存 estimateHands）以缩小速度差距。
