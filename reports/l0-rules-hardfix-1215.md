# L0 牌型识别硬错修复收尾（2026-12-15 晚）

> 承接会话2（l0rules）。只改 `games/guandan/` 规则层与契约哈希，未碰引擎/平台/前端/治理，未提交。

## 一、修复清单

| 编号 | 缺陷 | 修法 |
|---|---|---|
| B1 | 级牌炸按自然点数比，级牌=9 时 9 炸压不过 K 炸 | `detectBomb` 对级牌炸改用 `cardPower()`（evaluation 唯一出口 `LEVEL_CARD_VALUE=800`），普通炸仍自然点数 |
| B2 | 6 张 A 炸能压 8 张 3 炸 | `canBeat` 同级炸弹先比 `size` 再比 `power`；同花顺/5 张/6 张跨级关系不变 |
| B3 | 连对：百搭补不出新对；44+55+2 百搭误判钢板；王进连对 | 重写 `detectConsecutivePairs` 为枚举连续 3 点窗口，百搭可凭空补完整对，显式拒绝 joker |
| B4 | 钢板无 joker 拦截 | `detectPlate` 首行显式拒绝 joker |
| B5 | 还贡未校验「小于所收贡牌」 | `validateTribute` 增 `given` 参数校验，`game.js` 提交时透传 `t.given`；引擎侧无需改（唯一调用方就是 game.js） |
| B6 | 出牌只按 id 校验，牌面用客户端数据（作弊/脏历史） | `play()` 按 id 从手牌回查真实牌对象，identify/lastPlay/seatPlays/history 全存真实牌 |

## 二、架构纪律

- 牌力数值唯一出口 `evaluation.js` 不变；B1 复用 `LEVEL_CARD_VALUE`，未复制定义。
- `actions.inferLevel` 读单张 `cardValue`（`power===800` + 首张 rank），与炸弹 `info.power` 无关，复核测试通过，`actions.js` 未改。
- B1 两条 genesis 旧测试（「级牌炸不应虚高」「A 炸压 2 炸」）口径错误，已改级牌炸 power=800 并写明理由；`check_l0_modules` 硬编码 identify 67/67，故条数保持。

## 三、L0_CONTRACT.json SHA256 同步（旧 → 新）

- identify.js: `28786655…f9888` → `5e3b317b…ac7a`
- game.js: `55dd50e5…a83e3` → `b60dbcf9…524b`
- tribute.js: `45f47314…e722` → `4c24da96…b808`
- actions.js 未变。

## 四、验收

- 主控实测：级牌 9 炸 power=800 > K 炸 13 且可压；6A 炸不能压 8×3 炸；44+66+2 百搭、44+55+2 百搭均正确判三连对。
- `node --test games/guandan/*.test.js` 112/112；`npm test` 181/181，fail 0；check_contract 14/14；check_l0_modules 16/16；check_experiments 账本自洽。

## 五、边界与遗留

- 改动文件：`identify.js`、`tribute.js`、`game.js`、`L0_CONTRACT.json`、`identify.test.js`（修 2 条旧口径），新增 `l0rules_identify.test.js`（B1–B4，12 条）、`l0rules.test.js`（B5/B6 + inferLevel 复核，8 条）。
- 未碰 L1 引擎、L2 平台、`public/`、`docs/`、`dsh.*.json`、`tools/`；未提交。
- 遗留（不在本会话边界）：`platform/ws.js:541` `captureDecision` 仍用 `msg.cards` 做采集快照（仅观测，不影响对局真伪）；前端结算卡本地重算分数无测试锁；级牌炸 power=800 对回放/旧库历史数据的兼容性需在 L3 会话复核。
