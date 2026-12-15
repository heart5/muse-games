# A 类安全纵深收尾（2026-12-15 深夜）

> 承接主控建议的 A 类三件中的两件（A1 服务端白名单+CSP、A2 排行榜 user_id）。A3 服务端白名单外的第三件已含在 A1 内。纯 L2 + L3 一段，未碰 L0/L1 三引擎，未提交。

## 一、A1 服务端安全纵深

### 昵称/用户名字符白名单
- 新增 `platform/validation.js`：统一 `validateName/validateNickname/validateUsername`，白名单按 Unicode 码点 `\p{L}\p{N} _\-.·（）()、，,。：:；;！!？?~～@#%+=*\/\p{Extended_Pictographic}`，拒绝 `< > & " '` 与控制字符。
- 4 处入口复用：`auth.js` claim/register、`account.js` 改昵称、`emailauth.js` 邮箱注册；原 register/emailauth 完全不校验 nickname，现一并纳入；统一先 `String()`，顺手修掉 register 对 number 直接 `.length` 的挂死 bug（前轮审查 K 项）。

### CSP 响应头
- `platform/server.js` 新增 `CSP_POLICY` 与 `cspMiddleware`，放在 `/api` 路由之前。策略：`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' https: ws: wss:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`。
- 静态检查依据：index.html 无 inline `<script>`（脚本均同源 `?v=`），有大量 `style="..."` 内联属性（故 style 留 unsafe-inline），WebSocket 同源（connect-src 显式加 ws/wss），无 iframe/object/embed/base。未引入依赖。

## 二、A2 排行榜按 user_id 定位

- `platform/server.js` `/api/rankings` SELECT 加 `u.id AS user_id`（接口契约：服务端加字段，前端同名消费）。
- `public/app.js` `fillResultTotals()` 历史总分改按 user_id 索引；当前用户座位用 `USER.id` 精确匹配，重名不串分；老接口无 user_id 时回退 nickname，中间态不崩。
- **遗留**：非当前用户座位（队友/对手）因 `publicState().seats` 未下发 `userId`（改 lobby.js 超边界），仍按 nickname 索引，重名时这几行可能错位。需主控决策是否另开会话补 lobby.js（见下）。

## 三、验收

- `node --test platform/security.test.js` 14/14；`platform/*.test.js` 55/55；`npm test` 206/206（原 192 + 新 14），fail 0；契约 14/14；L0 模块 16/16；账本自洽。
- 两会话并行改 `server.js`（A1 CSP 段 / A2 rankings 段）经复核共存无覆盖，各自 diff 在不同行段。
- 改动文件：`platform/validation.js`、`platform/security.test.js`（新增）、`platform/auth.js`、`platform/account.js`、`platform/emailauth.js`、`platform/server.js`、`public/app.js`。未 commit，未碰生产/引擎。

## 四、待主控决策

A2 遗留：是否在 `platform/lobby.js publicState().seats` 下发 `userId`，让队友/对手座位的累计分也按 user_id 定位（彻底消除重名串分）。需改 L2 + L3 一行，属小型跨层改动。
