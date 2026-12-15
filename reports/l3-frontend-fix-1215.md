# L3 前端层修复收尾（2026-12-15 晚）

> 承接会话5（l3frontend）。只改 `public/`，未碰 L0/L1/L2/治理，未提交。

## 一、修复清单

| 编号 | 缺陷 | 修法 |
|---|---|---|
| J 高 | 存储型 HTML 注入：前端零转义，昵称只校验长度 | app.js 顶部统一 `esc()`（&<>"' 五实体），replay-board.js 同源定义；排行榜/座位名/选座卡/待压提示/结算名次/累计分/历史分/复盘流/棋盘全部过 esc |
| K 中 | 恢复牌局读不存在的 `msg.room.paused`，永不自动解封 | 改判 `msg.room.status === 'paused'`；保留 `app.js` 原有 pendingResumeRoomId 竞态处理 |
| L 中 | 顶层 `JSON.parse(localStorage)` 无保护，脏数据让整个 app 不执行 | try/catch 包裹，失败 USER=null 并清键 |
| M 中 | 断线重连无实例守卫，游客转正可并发两条 WS | onclose/onmessage 加 `thisWS` 闭包守卫；重连定时器复核实例；ping 从全局 setInterval 改为按连接生命周期创建/清理 |
| N 中 | 结算卡按昵称反查座位/排行榜，重名串位 | result-row 加 `data-seat` 按座位索引；不再从 textContent 反解昵称 |
| O 低 | turn_timer 常量硬编码；房主改设置被拒无反馈；引擎列表漂移；禁止缩放 | 读 `msg.duration`/`msg.selectAt`；新增 `room_settings_updated`/`engines` case（onopen 发 get_engines 替换本地常量）；viewport 允许 2x 缩放 |

## 二、架构纪律

- 注入修复用统一 `esc()` 出口，不在每个插值点手写替换——积木化、可审计。
- 前端只展示服务端数据，不重新实现规则/计分。

## 三、验收

- 改前静态复现 22/23 项；改后 `/tmp/l3_after_check.py` 41/41 全 PASS；functional 5 组 XSS payload 全部实体化。
- `grep -c "esc(" public/app.js` = 15、replay-board.js = 10；`msg.room.paused` 清零。
- `node --check` app.js/replay-board.js 通过；`npm test` 192/192，fail 0；契约 14/14；L0 模块 16/16；账本自洽。
- 改动文件：`public/app.js`、`public/replay-board.js`、`public/index.html`。未 commit，未碰生产端口/账号。

## 四、遗留（需 L2 治理会话处理）

- 服务端昵称字符集白名单（`platform/auth.js`、`account.js`、`emailauth.js`）——前端转义是第一道防线，服务端白名单仍需补。
- CSP 头缺失（`platform/server.js`）——加 `Content-Security-Policy` 可把注入降级为布局破坏。
- `/api/rankings` 不返回 user_id，历史总分仍按 nickname 索引；两人重名无法区分，需服务端加 id。
