# GD_MCTS_TIME_BUDGET · 生产决策时间上限（诊断止血）

## 背景
生产 v2 强档单手决策实测 ~43.6s（tier4 起手），偶发几十秒卡顿。
根因：`resolveBudgetMs` 默认返回 Infinity，`mctsBudget=80` 从未生效，
每手跑满 25（后 12）世界 × 候选 × 80 步 rollout，无墙钟上限。

## 方案
`resolveBudgetMs` 支持 `GD_MCTS_TIME_BUDGET` 设为正整数毫秒，作为
`mctsRank` / `evalPass` 每次调用的 deadline。粒度为单次 rollout（3~18ms），
足够细。默认未设 → Infinity（确定性门禁路径逐字节不变）。

## 验证
- 默认（未设 env）：本地单手 ~8s，确定性门禁 12/12 通过，契约 14/14、L0 16/16。
- 设 `GD_MCTS_TIME_BUDGET=2000`：本地单手 ~2.1s（3 次 2068/2114/2206ms）。
- 单次 rollout 耗时 p50=3.6ms / p95=7.8ms / max=17.8ms → 2s 预算仍容纳 ~550 次 rollout。

## 性质
诊断止血开关，非棋力实验：设 env 后生产结果不再跨进程确定
（测试/离线默认不设，不受影响）。生产通过 systemd drop-in 灰度开启。
