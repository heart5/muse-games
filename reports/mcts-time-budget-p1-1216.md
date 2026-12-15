# P1-1 — MCTS 墙钟时间预算破坏确定性修复（flag 保护 + 集群 A/B）（2026-12-16）

> 会话主题：P1-1 · 改动限于 L1 共享工具层 `engines/shared/mcts.js` 的时间预算段（与 P1-2 同世界修复同文件不同段，共存不冲突）。默认行为逐字节等价；本轮只交付「带 flag 的修复 + 确定性验证 + A/B 数据」，是否启用由主控裁决。

## 一、根因（已定位 + 实测复现）

`games/guandan/engines/shared/mcts.js` 的预算走墙钟：

- `resolveBudgetMs` 在 `GD_MCTS_TIME_BUDGET` 或 `opts.timeBudgetMs` 为正数毫秒时返回该毫秒数；`mctsRank`(:570)/`evalPass`(:752) 算 `deadline = Date.now() + budgetMs`；循环里两处 `Date.now() > deadline` 即 break。
- 后果：同 seed 在不同机器负载下，采样世界数不同 → 结果不可复现（赢家/名次/步数漂移）。
- 默认 `budget=Infinity` 时不受影响（`Date.now() > Infinity` 恒 false），确定性保持。
- **本轮实测复现**：`GD_MCTS_TIME_BUDGET=3 node tools/check_determinism.mjs --groups 6` → 5/6 组 BAD（跨档位赢家翻转，详见 §五）。

## 二、修法（flag 保护，默认关）

新增实验开关 `GD_MCTS_FIXED_BUDGET`（默认 0，per-decision 读 env）：

- **关（默认）**：`resolveFixedBudgetEvals()` 恒返回 `Infinity` → `budgetHit()` 退回原 `Date.now()` 墙钟比较，逐字节等价——保护既有 400 对结论与 v1/v2 当前强度。
- **开（1）**：`budgetMs` 正数时，按**固定迭代计数**替代墙钟——`fixedCap = max(1, floor(budgetMs / MS_PER_EVAL))`，`MS_PER_EVAL = 4`（单次 world×candidate 评估的历史典型开销，依据 `reports/mcts-time-budget-1212.md`：rollout p50=3.6ms/p95=7.8ms，取整 4ms）。`mctsRank` 按 `evals`（world×candidate）计数、`evalPass` 按 world 计数，到 cap 即 break；同 seed + 同 budgetMs 必然逐字节一致。

**口径设计说明（与 budgetMs 语义不冲突）**：固定计数是对「该墙钟预算能容纳多少次评估」的确定性近似（4ms/次是实测中位数取整），不是新的时间单位；flag 关时完全不参与。`budgetMs=Infinity`（默认）时 `resolveFixedBudgetEvals` 直接返回 Infinity，flag 开也不改变默认路径。管理钩子 `setBudgetOverrideMs/BUDGET_OVERRIDE_MS`（`platform/admin_budget.js` 依赖）仍经 `resolveBudgetMs` 流入固定口径，flag 开时照常生效（见 §四测试 5）。

实现要点：只在 `resolveBudgetMs` 之后新增一层 `resolveFixedBudgetEvals` 与 `budgetHit` 闭包；flag 关时 `deadline` 计算保留、`budgetHit` 的比较表达式与原 `Date.now() > deadline` 逐字一致；未重构 P1-2 代码。

## 三、改动文件

| 文件 | 改动 |
|---|---|
| `games/guandan/engines/shared/mcts.js` | 新增 `MS_PER_EVAL=4` / `resolveFixedBudgetEvals()`；`mctsRank`、`evalPass` 各加 `budgetHit` 计数分支，flag 关走原墙钟 |
| `dsh.experiments.json` | 新增 `mcts-fixed-budget` 条目（active / active-research / pairing=none / probe=false / engine=v1,v2 / metric=determinism） |
| `dsh.cluster.json` | 四个 `envPassthrough` 块加入 `GD_MCTS_FIXED_BUDGET`（手动同步生成物，未跑生成器） |
| `tools/check_experiments.mjs` | `AUTHORITATIVE_FLAGS` 加 `GD_MCTS_FIXED_BUDGET` |
| `games/guandan/mcts_time_budget.test.js` | 新增 5 个回归测试（见 §四） |
| `reports/mcts-time-budget-p1-1216.md` | 本报告 |

`git diff --stat`（截至本轮，未 commit）：

```
 dsh.cluster.json                     |  8 ++++
 dsh.experiments.json                 | 54 +++++++++++++++++++++++++++
 games/guandan/engines/shared/mcts.js | 72 ++++++++++++++++++++++++++++++++----
 tools/check_experiments.mjs          |  4 ++
 4 files changed, 131 insertions(+), 7 deletions(-)
```

（两个测试文件与两份 P1 报告为未跟踪新文件，不计入 `git diff --stat`。）

## 四、测试结果

### 4.1 新增回归测试 `node --test games/guandan/mcts_time_budget.test.js`（5/5 全绿）

用子进程隔离 env 与可控假时钟（`Date.now` 按固定步长推进），并以「当前源码派生、固定预算恒 Infinity」的副本作逐字节等价对照：

1. flag 关（默认）：在 clockStep=0/1/4 三种墙钟推进下，输出与纯墙钟副本**逐字节一致**。
2. flag 关 + 默认 Infinity（未设 TIME_BUDGET）：两次结果一致，跑满 30 世界。
3. flag 开：`budgetMs=16`（cap=4）时，假时钟 step=0 与 step=100000 结果**完全相同**——证明按计数 break，不看墙钟；worldsUsed 稳定为 2（ceil(4/3)，3 个候选）。
4. flag 开 vs 关对照：flag 关在 step=1 与 step=500（模拟慢/快负载）下结果不同（缺陷复现）；flag 开在同两种负载下结果一致（修复生效）。
5. 管理钩子：`setBudgetOverrideMs(80)` 在 flag 开时把 cap 从 4 放大到 20、worldsUsed 增加；`setBudgetOverrideMs(null)` 回到 env 基线——钩子仍生效。

### 4.2 全套门禁（实跑）

- `node --test games/guandan/mcts_time_budget.test.js`：5/5。
- `npm test`：全绿（216+ 用例；`check_contract` 14/14、`check_l0_modules` 16/16、`check_experiments --strict` 账本自洽——flag 唯一、权威清单覆盖、report 存在、cluster env 一致）。NOTE：两份 P1 报告与新测试未跟踪（本轮不 commit，符合预期）+ 存量账本额外项。

## 五、确定性验证（主验收）

命令与输出（同 seed 连跑两次，逐字节比对 winner/steps/history/剩余手牌/阶段/结果）：

| 场景 | 命令 | 结果 |
|---|---|---|
| **flag 关（对照，证明缺陷仍在）** | `GD_MCTS_TIME_BUDGET=3 node tools/check_determinism.mjs --groups 6` | **5/6 BAD**，赢家/名次翻转（缺陷复现） |
| **flag 开（修复验证）** | `GD_MCTS_FIXED_BUDGET=1 GD_MCTS_TIME_BUDGET=3 node tools/check_determinism.mjs --groups 6` | **6/6 OK**，两次逐字节一致 ✅ |

对照说明：flag 关时 5 组不可复现（墙钟预算随负载漂移），flag 开时同场景全绿——证明修复确实由 flag 提供，而非测试假象。

## 六、A/B 验收（集群 v1，镜像 seed，400 对）

- 命令：`GD_MCTS_TIME_BUDGET=16 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 4 --flag GD_MCTS_FIXED_BUDGET --on 1 --engine v1 --no-selfcheck`
- **为何要设 `GD_MCTS_TIME_BUDGET=16`**：tier4 的 CFG `mctsBudget=80` 只在 `GD_MCTS_TIME_BUDGET='1'`（旧兜底）时生效；未设 env 时 `resolveBudgetMs` 返回 Infinity，墙钟预算根本不触发 → flag 成 no-op。设 16ms 让两臂预算都真实绑定（固定计数 cap=4 ≈ 墙钟典型 4ms/次×4=16ms，语义近似对齐）。
- **为何 `--no-selfcheck`**：本 flag 是确定性修复（`pairing=none`、`probe=false`），集群的 mirror-seed 归属自检不适用（ab_worker 按声明跳过并拒绝）；主验收改由 §五确定性对照承担（flag 开/关行为差异已实测证明非死 flag）。
- 跑前 `--probe`：7 节点在线（本机 proot / WSL(i7) / Pixel6Pro / 恒创云HCX / 腾讯云Win / 腾讯云TC / P50Pro）。Pixel6Pro LAN 不通，自动回退跳板成功；腾讯云TC 多次过载被自适应队列暂停让路。

**结果**：

| 指标 | 值 |
|---|---|
| 实际局数 | 400 对 = 800 局（与请求一致，无缺局） |
| ON 胜 / OFF 胜 | 381 : 419 |
| 胜率（开启方） | **47.6%** |
| 95% CI | **[44.2%, 51.1%]**（p=0.476, n=800, ±1.96·√(p(1−p)/n)） |
| errs | 0 |
| 参与节点 | 7（全部在线节点） |
| 耗时 | 98.9s |
| 代码版本 | 57d282e0950d |
| 归属自检 | 跳过（diagnostic 型，主验收由确定性对照提供） |

**门槛**：≥53% 且 CI 下界 >50% 为正；≤47% 且 CI 上界 <50% 为负；否则 inconclusive（中性）。

**结论：inconclusive（中性）** —— 胜率 47.6%，虽点估计略低于 50%，但 CI [44.2%, 51.1%] 跨 50%，不满足负收益门槛（CI 上界 51.1% > 50%）。固定计数预算与墙钟预算在近似对齐的 16ms 口径下未测出可分辨的棋力差异。按任务约定，无论结论如何**不改 flag 默认值（保持 0）**；是否启用由主控裁决。

## 七、架构纪律与风险

- flag 关逐字节等价（回归测试 1/2 实测），不动 shared 默认行为，不污染 400 对 A/B 基准。
- 管理钩子 `setBudgetOverrideMs` 保留且 flag 开仍生效（回归测试 5 实测）。
- 三引擎：v3 走 Python 不受影响；v2 走同一共享层但未单独验证（A/B 只测 v1）——报告标注，待主控裁决是否补 v2。
- 未顺手重构；P1-2 的 `GD_MCTS_PASS_SAME_WORLD` 改动完整保留、与之共存。
- 未 commit；未碰生产端口；只改生成物 `dsh.cluster.json`，未改集群配置源。
- v1 A/B 用 `GD_MCTS_TIME_BUDGET=16` 属人为小预算（让墙钟绑定），与生产默认 Infinity 不等价；生产若启用本 flag 需先明确 budget 口径（建议保持 Infinity，则本 flag 实际不改变行为，仅提供确定性兜底语义）。

## 八、结论摘要

- ✅ 缺陷复现：flag 关 + `GD_MCTS_TIME_BUDGET=3` → 5/6 BAD。
- ✅ 修复验证：flag 开 + 同场景 → 6/6 全绿（确定性主验收通过）。
- ✅ 逐字节等价：flag 关在可控时钟下与改动前完全一致；管理钩子保留。
- ✅ 门禁：`npm test` 全绿（216+ 用例，check_experiments --strict、cluster env 一致）。
- ⚪ A/B：47.6%（CI 跨 50%）→ inconclusive，不改默认值（保持 0），启用与否由主控裁决。
