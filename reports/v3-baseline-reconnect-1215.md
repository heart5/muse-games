# v3 潜渊：基座能力补接 · 阶段1（2026-12-15 晚）

> 承接 `reports/v3-ab-final-1215.md`（400对 A/B = 44.8% 负向）。用户实测体感：v3 能力不错，但「无端出大牌」「压队友」突出，判断是"基座能力没接上"，要求两者都做（JS补丁 + 历史链路）。

## 一、根因诊断（只读核实，已完成）

**牌局记录（采集端）没问题**：AI 座位每手经 `captureDecision` 写入 `match_actions.decision_context`（含 engine 标签），v3 打的局也照记——用户"记牌是共享功能"的判断对。

**断点在消费端（喂给引擎决策）**：
- `v3.js:gameToPayload` 只发「当前剩余手牌 + 上一手」，不含历史出牌；
- guandan-rl 模型输入 `encode_history`（`src/py.rs:540`）本来吃历史出牌序列——基座记牌能力存在；
- 但 `gd_decide_server.py` 每请求新建 Game 调 `set_view`，而 `set_view` 把 `g.played=[[0;54];4]`、`g.history.clear()`（py.rs:212/219）**强制清零**，还把传来的剩余手牌当作原始发牌 `dealt`；
- 结果：RL 看到的是"没人出过牌、每人只剩手上这些"的假局面，历史特征全是空的。

→ 解释两个症状：无端出大牌（不知大牌出没出过）、压队友（看不到队友领出历史 + 无让权硬规则）。

## 二、阶段1a：让权硬规则补接（已做）

- `v3.js` import `shouldYieldToPartner`，在 `sanitizeMove` 之后注入；`GD_V3_TEAMPLAY=1` 才生效，默认 0 逐字节等价（保护既有 400 对结论）。
- 与 v1/v2 **同口径**（同一函数、同样读 `GD_FIX_YIELD_BOMB`）——不做"修正"，保证 A/B 可比。
- 单元验证：队友领出+我炸弹 → `pass:true(不炸队友)`；对手领出 → 不让。正确。
- 门禁 `npm test` 通过；HCX 同步、语法通过。
- 100 对 A/B 验证中（`GD_V3_TEAMPLAY=1`，`/tmp/v3ab_yield.json`）。

## 三、阶段1b：大牌补丁降级（重要判断）

**暂不做简单"少出大牌"后处理规则**——v1 源码注释铁证：「把记牌用来鼓励出大牌是负收益（实测降到 38%）」；且 v1 的高档前瞻 `canFollowAfter` 是死代码（tier4/5 走 MCTS 上游 return）。真正生效的大牌纪律是 MCTS 内部的 bombFloor/blockAt/thrift，不是后处理能简单补的。

→ "无端出大牌"的正确修法是阶段2（把真实历史喂给 RL，让它自己知道外面剩什么牌），不是硬编码"少出大牌"。

## 四、阶段2（待排期，另立会话）

改 Rust `set_view` 签名使其能接收 played/history + 服务端传历史 + v3 payload 补历史序列。要重新编译 `_core`。工作量大，等阶段1a A/B 验证后再定。

## 五、边界

- v3.js 属另一会话成果，本轮经用户明确授权改造（承接多机改造授权）。
- 未碰生产 RL 模型、未改 v1/v2。
