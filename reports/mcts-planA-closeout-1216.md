# MCTS 方案 A 收尾 + 本轮 MCTS 工作总结（2026-12-16）

> 承接 C2 诊断与两个 P1 修复。本轮按主控安排"先做 2（两个 P1），再搞 1（方案 A）"完成。未改 shared/mcts.js 默认行为，未 commit。

## 一、方案 A：性格参数上移（v1/v2 独立 profile）

- **shared/mcts.js**：新增导出 `DEFAULT_MCTS_PROFILE`（Object.freeze）与 `resolveProfile()`；4 处写死的策略常量全部改为 `opts.profile` 注入，默认=原写死值：
  1. payoff 权重（rankFirst/rankSecond/rankLose/rankStep/oppFinish/handDiffWeight）
  2. 默认 rollout 档位 `tier2`（删除写死 `DEFAULT_ROLLOUT_POLICY` 常量）
  3. 硬规则"对手剩≤N 必压"阈值（blockOppLeftMax=3）
  4. 候选 topK 默认 5
- **v1/decision.js**：新增 `V1_MCTS_PROFILE`（冻结），调用 mctsDecide 时传 `profile`。
- **v2/base.js**：新增 `V2_MCTS_PROFILE`（冻结），调用 decideMCTS 时传 `profile`。
- **逐字节等价证据**：改动前先采固定 seed 基线快照（决策 3 线 + 排名 2 档 + payoff 6 口径），改动后四路 deepEqual 基线全过：不传 profile / 传 DEFAULT / 传 V1 / 传 V2，彼此也一致。反证：改 rankFirst 7→收益 100 变 7；blockOppLeftMax 3→1→对手剩 2 张不再触发。源码断言 shared 不 import 任何引擎、无写死常量残留。

## 二、本轮 MCTS 三件事总览

| 项 | 内容 | 结论 |
|---|---|---|
| C2 诊断 | MCTS 混着客观机制+引擎性格；性格大部分已注入化；endgame 共享合理、MCTS 该共享工具而非性格 | 本轮不动默认行为；推荐方案 A |
| P1-2 | 过/出不同采样世界（rng 异或种子）→ GD_MCTS_PASS_SAME_WORLD 默认关 | 集群 400 对 50.0% 中性 → flag 不启用 |
| P1-1 | 墙钟预算破坏确定性 → GD_MCTS_FIXED_BUDGET 默认关 | flag 关 5/6 BAD vs 开 6/6 全绿；集群 400 对 47.6% 中性 → flag 不启用 |
| 方案 A | 4 处性格上移到 v1/v2 profile，逐字节等价 | 231/231、确定性 12/12；结构解耦达成 |

## 三、架构纪律（用户核心诉求）

- **三引擎独立发展**：v1/v2 各有自己的 MCTS profile 常量，将来可各改各的，shared 不再焊死性格；v3 走 Python 天然独立。
- **默认逐字节等价**：两个 P1 flag 默认 0、方案 A 不传 profile 也等价——所有改动都不改变当前线上棋力，既有 400 对 A/B 基准保持有效。
- 治理：两个 P1 flag 已登记（账本 42 条/权威 37 flag），方案 A 无需新 flag。

## 四、验收

- `npm test` 231/231、契约 14/14、L0 模块 16/16、账本自洽；`check_determinism --groups 12` 12/12。
- 改动文件：`engines/shared/mcts.js`、`engines/v1/decision.js`、`engines/v2/base.js`，加 3 个测试文件（pass_world/time_budget/profile）、4 份报告，及治理文件（dsh.experiments.json/dsh.cluster.json/check_experiments.mjs）。未 commit，未碰生产端口/配置源。

## 五、部署与冒烟（已完成）

- 已提交 `3695de1` 并部署生产（23/23 端到端验证通过，HEAD/进程时间核对无误）。因默认逐字节等价，线上棋力不变。
- **实战冒烟**（集群 120 对 bench，tier3 vs tier5，v1）：满额 120 局，低档胜率 **45.0%**（54:66），err=0，6 节点产出（腾讯云 Win 过载跳过、Pixel6Pro 回退跳板成功），耗时 190.5s。与权威基线 45.7%±5 一致（偏差 0.7pp）——方案 A 的默认等价在实战中确认，无崩溃无异常。

## 六、下一步（待主控）

- 这轮 MCTS 改动已部署；因默认逐字节等价，线上棋力不变，收益是结构/治理层面。
- 若将来要启用两个 P1 flag：需按各自场景（设正数时间预算 / 关注过牌质量）补 v2 独立 A/B。
- 方案 A 后，v1/v2 profile 初值相同；若要真正"各自优化"，下一步是给某个引擎单独调 profile 参数并跑 A/B（属新实验）。
