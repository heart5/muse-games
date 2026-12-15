# C1 残局 handKey 花色串键修复登记（2026-12-16）

> 账本条目：`endgame-suit-key`（flag `GD_ENDGAME_SUIT_KEY`）。
> 本报告为该实验 `report` 字段引用的落纸说明；C1 代码改动在 `games/guandan/foundation/endgame.js`，本会话（C3 治理）只做登记，不改生产代码。

## 1. 问题

残局求解器 `handKey` 旧口径只按 `rank → count` 计数、忽略花色（`c.isJoker ? 'BJ'/'SJ' : c.rank`，再排序拼接 count）。当手牌含红桃级牌（万能牌）或可能组成同花顺时，不同花色的手牌会共享同一个 memo key，`minHands` 给出错误的最少手数。

复现用例：`level='7'`，手牌 `♥7 ♠7 ♣7 ♠8 ♥6 ♣4 ♠5`——

- 旧口径误报 score 2，实际走 straight 后剩 `♥7♣7`（真实需 3 手），因 key 把 `♥7♣7` 与可拆成两张单牌的 `♠7♣7`（cost 2）视为同一状态而串键；
- 正确应走 `pair77`，剩 5 张 1 手 → 总 cost 2。

## 2. 修法与 flag 口径

新增实验开关 `GD_ENDGAME_SUIT_KEY`（默认 `0`）：

- **关（默认 `0`）**：沿用旧 `rank-count` 口径，`handKey` 逐字节等价，保护既有 400 对结论与 L0 契约语义；
- **开（`1`）**：`handKey` 改为每张牌 `suit+rank`（王为 `BJ`/`SJ`）排序后 `|` 拼接，区分花色，修复万能牌/同花顺导致的 memo 串键错解。

开关在 `solveEndgame` 调用时读 `process.env.GD_ENDGAME_SUIT_KEY === '1'`（模块级 `const` 会在 import 时定型，同进程切 env 无效），并透传到 `minHands(..., suitKey)` 与 `handKey(hand, suitKey)`，与 A2 `GD_EG_NODE_BUDGET` 跟改同理。

## 3. 验证

- **逐字节等价**：flag 关时 1500 组随机手牌与原实现对比，`diffs=0`。
- **复现用例**（子进程隔离 env，见 `games/guandan/endgame_suit.test.js`）：
  - flag 关：`{ score: 2, cards: [♣4,♠5,♥6,♠7,♠8], action: 'play' }`（走 straight，旧行为不变）；
  - flag 开：`score 2 / action play`，出牌为 `[♠7,♣7]`（走 pair77，修复串键）；
  - 两口径出牌不同，证明开关确实切换了口径。
- **测试结果**：`npm test` 全绿（210 基础 + 4 C1 花色用例；契约 14/14、L0 模块 16/16）。

## 4. 契约哈希

`games/guandan/L0_CONTRACT.json` 中 `endgame.js` 条目：

- 旧：`ad7e6c53af50629e5bf253f229e60cc037d551b25168d4bef1beed3b1426191a`（2026-12-14 §11.2 退役 GD_V2_EG2 后）
- 新：`d175ce3978576ab44d36e6f85174cc2c692ae281320b88949b79cf08957d8b0d`（2026-12-16 C1 花色串键修复）

其余客观逻辑不变，默认轨迹与改前逐字节等价。

## 5. 治理登记（C3 治理会话）

- `dsh.experiments.json`：新增 `endgame-suit-key` 条目（账本 39→40）。
- `tools/check_experiments.mjs`：`AUTHORITATIVE_FLAGS` 新增 `GD_ENDGAME_SUIT_KEY`（权威清单 34→35），并同步计数注释。
- 门禁：`node tools/check_experiments.mjs --strict` exit 0，无 BAD；`npm test` 全绿。

A/B 棋力评估待后续（默认关零行为变化，先保护既有结论）。
