# L2 平台层 P0 修复收尾（2026-12-15 晚）

> 承接主控审查（见对话 2026-12-15 梳理）中的平台层 A–G 缺陷。本轮只改 `platform/`，不碰 L0/L1/前端/治理，未提交。

## 一、修复清单（根因 → 修法）

| 编号 | 缺陷 | 根因 | 修法 |
|---|---|---|---|
| A | 任意用户可开局/覆盖封盘房 | `ws.js` 的 `start_game` 权限 if 是空块；`Room.start()` 不挡 paused | 新增 `assertHost`/`assertInSeat`/`assertNotPaused` helper，case 收敛调用；`Room.start()` 加 disposed/paused 双防线 |
| B | 在座非房主可重开整场、清空封盘进度 | `restart_match` 只查在座 | 同一 `assertHost` + paused 校验；`Room.restartMatch()` 挡 paused |
| C | 非法出牌/过牌后回合永久卡死 | `cancelTurnTimer` 在 `play()` 判定 `res.ok` **之前**，失败分支直接 return，定时器被清且无重排 | cancel 挪到 `res.ok` 之后；`servedSug` 仍在 cancel 前取值，`captureDecision` 语义不变 |
| D | 封盘对局跨重启后战绩/排行/回放全丢 | `auditOrphanMatches` 在 `loadSuspended` 前执行，SQL 不排除 `suspended_rooms` | SQL 加 `room_id NOT IN (SELECT id FROM suspended_rooms)`；无该表的老库回退原查询 |
| E | 房间解散后定时器把房间写回 `suspended_rooms` 复活 | `Lobby.remove()` 只删内存+库行，不清定时器 | `Room` 加 `disposed` 标志与 `dispose()` 统一清定时器；`remove()` 调用它；ws 层各回调入口 `roomAlive()` 校验（基于 disposed，不耦合 Lobby 单例） |
| F | 非对象 JSON 消息抛 TypeError 被 uncaughtException 吞掉 | `const {type}=msg` 在 try 外且未判类型 | `handleMessage` 开头判非对象回 error，解构移进 try |
| G | `seat:2.5` 污染座位数组 | `Room.sit()` 未校验整数 | `Number.isInteger` 校验（对齐换座路径） |

## 二、架构纪律

- 权限判断收敛为 helper，不在每个 case 散写 if。
- 房间生命周期统一由 `Room.dispose()` 管定时器，外部只调一个方法。
- E 初版在 `scheduleAI` 主动 `clearTimeout(room._aiTimer)` 会丢掉唯一的 AI 推进（破坏原 ws.test.js）；改为只记录句柄供 dispose 清理，靠回调内 `currentSeat/phase` 校验让旧定时器自然失效。

## 三、验收

- `node --test platform/*.test.js`：41/41 全绿（含新增 `p0fixes.test.js` 12 条 A–G 回归测试）。
- 主控复核：`npm test` 161/161，fail 0；check_contract 14/14、check_l0_modules 16/16、check_experiments 账本自洽。
- 多文件并发跑曾出现一次基线 pass 超时，`--test-concurrency=1` 与 `--test-isolation=process` 均 28/28 全绿，确认是测试文件并发共享模块态干扰，非产品代码问题；默认并发重跑 `npm test` 亦全绿。

## 四、边界

- 改动文件：`platform/ws.js`、`platform/lobby.js`、`platform/suspend.js`、`platform/p0fixes.test.js`（新增，未跟踪）。
- 未碰 L0/L1、`public/`、`docs/`、`dsh.*.json`、`tools/`；未提交；全程临时 DB + 随机端口验证，未碰生产端口。
- 工作期间 HEAD 由 `15c7179` 前进到 `42efa8d`（另一会话 revert v3 让权补丁），与本轮改动无关。
