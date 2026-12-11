# GD_V2_OWNBASE A/B 报告（进行中）

- 日期：2026-12-11
- 开关：`GD_V2_OWNBASE`（默认 0 = v2 借 v1 compat 的 tier2 启发式；1 = v2 自有底座）
- 归属：`games/guandan/engines/v2.js` 的 `coreDecide`；底座实现 `engines/v2/base.js`
- 配对：mirror-seed 同档碰撞，引擎 v2

## 一、背景

路线 a 第一步已完成（MCTS 上移 shared，`ae4419f`）。第二步给 v2 建自有启发式底座，
使其彻底不依赖 v1 decision。按方案 β（只移植骨架、自己重写量纲）实现：

- 移植骨架：一把走完、手数增益符号、残局不省牌、平手择优；
- 不移植：v1 牌力量纲（1.6/0.9/5/2.5）、炸弹数值（-100/+230）、领出三块（会与
  v2 已有 topguard/compo 双重计分）、弱档 noise 兼作档位标记；
- 铁律 12：用语义函数（isLevelOrJoker / isHighCard）替代 v1 的 `>=15`/`>=13`；
- 队友让权自己判定，不复用 decision_base 的 playsBomb 恒 truthy 缺陷。

## 二、验证

- 底座单测 7/7（含"零 v1 依赖"源码级断言、确定性、一把走完、让权语义）；
- 隔离性：同一局面默认路径出钢板、开启路径出连对 → 两路确实不同；
- 默认关时 npm test 89/89、契约 14/14、模块 16/16、账本自洽。

## 三、A/B 结果

### 首轮结果作废（工具缺陷）

首轮 tier4 报 50.0%(400:400)、tier5 报 50.0%(200:200)。经负对照核实，
**这是集群 A/B 工具缺陷导致的空对照，不是真实结论**：
`ab_worker.mjs` 未透传 `--engine`，实际一直跑 v1，`GD_V2_*` 开关根本不读。
详见 reports/ab-tool-defect-1211.md。修复后重跑结果见下节。

### tier5 复核（集群 7 节点，200 对 = 400 局，322.6s，err=0）

```
GD_V2_OWNBASE=1 队 vs 0 队 | 开启方胜率 50.0% (200:200)
```

两个档位都是精确 50%，正在做负对照确认工具路径本身能测出差异
（用已知会改变行为的 GD_V2_COMPO 走同一路径）。

### 关键能力验证（独立于 A/B）

v2 自有底座可作为 policy 注入共享 MCTS，实测输出
`{"action":"play","n":6,"source":"mcts-lead"}` —— v2 已具备
「自有启发式 + 共享搜索」的完整能力，零 v1 依赖。

### 工具缺陷记录（与本次改动无关）

单机 `ab_collide.mjs --games N` 返回 `NaN 局`，用既有 flag `GD_V2_COMPO` 同样复现，
单进程 `--procs 1` 亦然 → 既有工具缺陷，非本次改动引入。集群 `--task ab` 路径正常。
待后续单独修复。

## 四、重跑结果（工具修复后，真实结论）

```
GD_V2_OWNBASE=1 队 vs 0 队 | tier4 | 800 局 | 7 节点 | 358.1s | err=0
开启方胜率 45.6% (365:435)，95%CI [42.2,49.1]，z=-2.47，p=0.013 —— 显著弱 4.4 点
```

**真实结论**：v2 自有底座（方案 β 纯启发式）显著弱于借 v1 的 tier2 启发式。
这符合 β 的预期代价（重写量纲、未继承 v1 的 112 行经验调参）。

### 关键缺口：A/B 里 v2 底座并未注入 MCTS

当前 `coreDecide` 调的是 `ownBaseDecide`（纯启发式 `decide`），
而 `GD_V2_OWNBASE=0` 的 v1 fallback 在 tier4 会走 v1 的 MCTS。
即本次对比是「v2 纯启发式」vs「v1 启发式+MCTS」——**不公平**：
路线 a 的设计是让 v2 底座注入共享 MCTS，但这一环还没接进 v2.js 主路径。

已独立验证注入可行：`decideMCTS(..., policy:{decide:v2decide, decideWithCfg:v2decideWithCfg})`
输出 `source:'mcts-lead'`。下一步应把 MCTS 注入接进 v2 主路径后重测。
