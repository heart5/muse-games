# 两引擎彻底解耦 · v2 客观属性自有化（2026-12-14）

> 结论：v2 生产源码对 `shared/decision_base.js` 的依赖归零。该文件现为 v1 独占。
> 纯结构变更、零行为变化（双树哈希一致）。

## 1. 背景：还剩什么没解耦

上一轮两次收口后，实测依赖边：

- v1 ↔ v2 互相 import：**0**（只有注释提到对方）。
- `shared/mcts.js`：**早已不 import `decision_base.js`**——第 25/542 行注释明确记录
  原 `seedCfgFor(tier)` 反向依赖已移除，让权由引擎经 `opts.policy.shouldYield` 注入。
  所以"连 mcts.js 也解耦"经核实**无需改动**。
- 唯一剩余：`v2/base.js:29` 从 `shared/decision_base.js` import 三个符号：
  `TYPE_HARDNESS`（牌型难压度）、`isBombType`（炸弹判定）、
  `shouldYieldToPartner`（v1 让权口径，2026-12-14 A/B 判负后确认 v2 维持此口径）。
  测试 `v2/base.test.js:7` 还从 shared 取 `effectiveCfg`。

## 2. 做了什么（单次变更）

1. 新建 `engines/v2/objective.js`：逐字快照 `TYPE_HARDNESS`、`BOMB_TYPES`、
   `isBombType`、`shouldYieldToPartner`（含 `GD_FIX_YIELD_BOMB` 默认 0 语义）。
   来源：`shared/decision_base.js:32-33 / 66-67 / 81-136`。
   头注释记录来源、日期、"v1/v2 两份快照不再自动同步"的解耦代价。
2. `v2/base.js:29` import 改指 `./objective.js`；相关注释同步更新。
3. `v2/base.test.js:7` 的 `effectiveCfg` 改指 `./cfg.js`（上一轮已解耦的本地表）。

`shared/decision_base.js` 本身**未改动**（v1 仍完整使用其 CFG/tierCfg/effectiveCfg/
牌型属性/让权函数）。

## 3. 零行为变化验证

| 检查 | 结果 |
|---|---|
| 三符号语义对比（objective vs shared） | `TYPE_HARDNESS` JSON 相等；`isBombType` 5 类牌型全等；`shouldYieldToPartner` 6 个牌局 × 2 种 flag 状态全等 ⇒ ALL_EQUAL true |
| 双树决策轨迹 | 低档 3 组全对局 + 高档 tier4/5 单步，共 812 行；SHA `7cb2fe34b95b5160a960b4baeb9280be0daf82bcd47e7ac27ea7ce9dd2e0716b` 两树一致 |
| `node --check` | objective.js / base.js / cfg.js / base.test.js 全 OK |
| 依赖边 | v2 目录内 `decision_base` 字样仅存于注释；生产 import 仅 `v1/decision.js` 一处 |
| 门禁 | npm test 16/16 · contract 14/14 · determinism 12/12 · check_experiments 37 条自洽 |

## 4. 解耦代价（明确记录）

`shouldYieldToPartner` 现有 v1/v2 两份快照。未来 v1 修改让权规则**不会自动同步**到 v2。
这是有意的：2026-12-14 A/B 已确认 v2 保持 v1 口径是有益配合，固化后 v2 不再被
v1 的让权改动波及。若要再同步，需走显式 A/B 立项。

## 5. 纪律核对

- [x] 零行为变化（双树哈希一致 + 三符号语义全等）
- [x] 不碰 v1 / shared / foundation / mcts.js（只新增 v2/objective.js + 改 2 处 import）
- [x] 一次一个变更；做后验证
- [x] 未 commit、未部署、未重启、未上集群

## 6. 最终依赖图

```
v1/decision.js ──┬──> shared/decision_base.js (CFG/档位/牌型属性/让权, v1 独占)
                 ├──> shared/mcts.js ──> foundation/*, rules, evaluation, game
                 └──> foundation/* (rng/enumeration/endgame/belief)

v2.js ──> v2/base.js ──┬──> v2/cfg.js (档位, 自有)
                       ├──> v2/objective.js (牌型属性/让权, 自有)
                       └──> shared/mcts.js ──> foundation/*, rules, evaluation, game
v2/*.js ──> foundation/*, rules, identify, evaluation (客观服务)
```

**两引擎彼此零 import；v2 对 `decision_base.js` 零 import；共享的只剩 foundation
客观底座与 mcts 搜索积木（策略由各引擎注入）。彻底解耦达成。**

V2_OBJECTIVE_DECOUPLING_DONE
