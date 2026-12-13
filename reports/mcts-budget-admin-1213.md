# P1-B · 在线预算管理钩子（2026-12-13）

## 背景
`GD_MCTS_TIME_BUDGET` 已是生产止血开关（`budget.conf` = 2000ms，`mcts.js:resolveBudgetMs` 每次调用读 env）。
但调值必须改 drop-in + `daemon-reload` + `restart`，会中断对局；非法值静默回退 Infinity，可能重新卡顿。

## 方案
- `mcts.js` 新增进程内覆盖值 `setBudgetOverrideMs(ms)` / `getBudgetOverrideMs()`：
  - 覆盖值优先于 env；`setBudgetOverrideMs(null)` 立即回到 env 基线；
  - 非法值（≤0 / NaN / 非有限）被忽略，不改变现状；
  - **未设覆盖时 `resolveBudgetMs` 输出与改动前逐字节一致**（env 缺省→Infinity，`'1'`→opts，正整数→该值）。
- `platform/admin_budget.js`：独立 express app，仅 `GET /budget`、`POST /budget`；
  `server.js` 仅在 `GD_MCTS_ADMIN=1` 时 `listen(端口, '127.0.0.1')`（默认 7801），未开启时零新端口、不加载模块。
- 验证：`platform/admin_budget.test.js` 3/3（覆盖值默认/非法忽略、GET、POST 即时生效与 reset）。

## 在线操作（HCX，仅本机）
```sh
# 读当前值
curl -s http://127.0.0.1:7801/budget
# 临时调到 800ms（立即生效，无需重启）
curl -s -X POST http://127.0.0.1:7801/budget -H 'content-type: application/json' -d '{"ms":800}'
# 回到 env 基线 2000ms
curl -s -X POST http://127.0.0.1:7801/budget -H 'content-type: application/json' -d '{"ms":"reset"}'
```
生产启用方式：`/etc/systemd/system/muse-games.service.d/` 增加 drop-in 设 `GD_MCTS_ADMIN=1`（可选 `GD_MCTS_ADMIN_PORT`），`daemon-reload` + 重启一次；之后调值不再重启。

## 风险 / 边界
- 钩子只绑 loopback、无鉴权；HCX 上其他本地用户如可连 127.0.0.1 则能调预算——部署前确认主机用户隔离（本阶段先不在生产开 `GD_MCTS_ADMIN`）。
- 在线调值后结果不再跨进程可复现（与现状一致）；测试/离线默认不设 flag/覆盖，逐字节不变。
- 不写文件、不改 env、不回显凭据、不碰生产 DB / 7002。
