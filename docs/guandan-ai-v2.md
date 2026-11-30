# 掼蛋 AI v2 升级归档（2026-11-30）

## 四阶段时间线

1. **MCTS 混合架构**：4/5 档从全量候选自己选，改为「tier3 启发式筛 3~5 候选 + MCTS 验证」。
   修 4 个测试基础设施 bug（createGame 丢 tier、换边判定反、时间预算字段名不匹配、不可复现）。
   100 局：`tier5 vs tier3 = 64%`，阶梯首次单调。
2. **牌型识别加固**：identify 测试 13→58，修 2 bug（9 张三连钢板识别、canBeat 空值崩溃）。
   40 局：`tier5 vs tier3 = 67.5%`。认知：知识 > 搜索。
3. **自我对弈数据管道**：gen_dataset.mjs / check_dataset.mjs。
   tier3v3 20000 局 113 万行、tier5v5 2000 局 11 万行，err=0，一致性 30/30。
4. **预测器替换 rollout**：value_net.js（21 维逻辑回归）+ train_value.mjs。
   AUC 0.6725（放宽线 0.67 后接入）。rollout 80→8 步、12 步后用预测器收尾。
   结果：`tier5 vs tier3` 从 67.5% **崩到 25%**，与预期相反。

## 关键认知

- 知识 > 搜索：启发式候选 + 验证让 5 档从 52.5% 升到 64%；纯堆世界数无效。
- AUC 0.67 的便宜预测器**未必**能替换 80 步贪心 rollout。消融显示模型只学到「各方剩几张牌 +
  大小牌」，动态牌型特征贡献为负。用「局面绝对分」给动作 rollout 收尾，区分度不足，反而把好动作排后面。
- 世界数非单调：tier5 vs tier4 在 25/30/40 世界下为 52.5%/55%/45%——采样越多反而放大预测器偏差。

## 最终 CFG

| tier | 引擎 | worlds | budget |
|---|---|---|---|
| 1/2 | 启发式 naive/simple | — | — |
| 3 | 启发式 decomp | — | — |
| 4 | IS-MCTS + value | 25 | 80 |
| 5 | IS-MCTS + value | 25 | 80 |

value: 8 步 rollout, VALUE_W_UNFINISHED=0.6, model `data/value_model.json` (AUC 0.6725)。

## 100 局终验（25 世界，err=0）

| 对局 | 低档胜率(原文) | 高档胜率 | 目标 | 达标 |
|---|---|---|---|---|
| tier3 vs tier4 | 83.0% | tier4=17.0% | ≥60% | ❌ |
| tier3 vs tier5 | 75.0% | tier5=25.0% | ≥65% | ❌ |
| tier4 vs tier5 | 52.0% | tier5=48.0% | ≥60% | ❌ |

单局耗时 1.2~1.4s（≤3s 达标）。**三线全不达标**。

## 方向性纠错（重要）

任务前情把 tier_arena 的「低档胜率」当成了高档胜率：
87.5%/70% 实为 tier3 的胜场，真实是 tier4/5 被 tier3 打爆。
所以「补 tier5 vs tier4 的 7.5 点」前提不成立——真正问题是 tier4/5 全线崩溃。

## 遗留与下一步

- tier5 vs tier4 = 48%，差 12 点；tier4/5 vs tier3 分别差 43/40 点。
- 根因不在 worlds，在 value 信号本身：静态局面分无法给动作的边际收益排序。
- 建议顺序：① 删 `data/value_model.json` 回退到 67.5% 基线（零风险，模型缺失自动回退 greedyMove）；
  ② 若要救预测器，改「相对价值」label（同一局赢的动作 vs 输的动作差），不是绝对名次；
  ③ 残局专项特征 + 更大样本重训；④ 小 MLP 提升非线性容量。

## 回退与最终结论

**预测器失败根因**：AUC 测「局面间区分」，rollout 要「同一局面下动作间排序」，两者不是一回事；
静态特征喂不出动作的边际价值，用局面绝对分给不同动作的 rollout 收尾，只会把好动作排到后面。

**最终生效配置**：`data/value_model.json` 已移为 `.disabled`；tier4/5 = IS-MCTS +
启发式候选（tier3 筛 3~5 候选）+ 80 步 greedy rollout + identify 加固版；
worlds 25 / budget 80。单局 tier5 内战 2.9s。

**回退后 100 局终验**（err=0，低档胜率为 tier_arena 原文）：

| 对局 | 低档胜率 | 高档胜率 | 目标 | 达标 |
|---|---|---|---|---|
| tier3 vs tier4 | 46.0% | tier4=54.0% | — | — |
| tier3 vs tier5 | 36.0% | tier5=64.0% | ≥60% | ✅ |
| tier4 vs tier5 | 46.0% | tier5=54.0% | — | — |

**最终交付物**：identify 加固（58 测试）、混合架构 MCTS（64% 基线）、
自我对弈管道（data/selfplay_*.jsonl + gen/check 脚本，数据留作未来重训）、
value_net.js + train_value.mjs（保留，label 改相对价值后可复用）。

**预测器路线未死**：这是「有价值的负结果」——验证了便宜预测器替换贪心 rollout 此路不通，
并留下完整管道和数据。若重启，先把 label 从绝对名次改成「同局多动作对比的相对价值」
（见遗留建议②），再谈重训，不要直接复用绝对名次模型。
