# P1-C · 真人回合建议异步化（2026-12-13）

## 背景
P1-A 把真人建议降到 tier3 后卡顿已基本消失，但 `scheduleAITurn` 仍在 `afterAction → scheduleAI`
同步栈里调 `decideWith`：若档位调回 tier5 或机器高负载，决策耗时会拖住 `action_done` 广播与出牌往返。

## 变更
- `platform/ws.js`：
  - `scheduleAITurn` 瘦身为「清旧定时器 + `++_turnGen` + `setTimeout(0, publishTurnSuggestion)`」，不再同步算牌。
  - 新 `publishTurnSuggestion(room, seat, gen)` 承担原计算/发布：入口校验 `gen === _turnGen`、
    仍在同回合且仍是真人回合；`catch` 决策异常 → 回落 `pass` 建议（不让回合卡死），
    决策后再校验一次 gen（防决策中途作废）。**20s deadline 从发布时刻起算**（P1-B 确认的设计点）。
  - `cancelTurnTimer` / `turnTouch` / `runTurnTimer` 均 `++_turnGen` + 撤 `_turnSuggestTimer`，
    杜绝玩家出牌/接管后旧异步建议复活。
  - `runTurnTimer` 不变：只读 `turnSuggestion` 出牌 → **界面亮牌 == 托管出牌** 不变量保持。
- `tools/check_platform_style.mjs`：K1 断言指向 `publishTurnSuggestion`，新增 P1-C 异步/代次/兜底断言；
  K5 三处调用改 `await` 一个 tick，并新增「代次作废后建议不复活」「过期 gen 直调发布体被拒」两项运行时断言。

## 收益 / 代价
- 收益：任何档位/负载下，决策都不阻塞 action 广播；异步结果不会污染新回合。
- 代价：每房间新增 `_turnGen` / `_turnSuggestTimer` 两个状态与 4 处作废逻辑；建议晚一个事件循环 tick 出现（无感）。

## 门禁
- `npm test` 全绿；`tools/check_platform_style.mjs` **87/87**（含 K5 12/12：
  「托管执行 == 建议」两端同为 `♠9 ♣Q ♥8 ♥J ♦10`，新增两项过期建议防护通过）。
- 契约 14/14、L0 16/16、实验 strict 全绿。`public/` 未改 ⇒ 无需 bump-assets。

## 风险 / 边界
- 不变量由 K5 运行时证明（同函数、同档位、同源发布，托管不重算）。
- 决策异常不会卡回合：pass 兜底仍走同一发布路径，界面与出牌同源。
- 不碰 L0 锁文件、muse-test.db、7002、注册登录/访客分析；不回显凭据。
