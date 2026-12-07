# 掼蛋 AI 工程 · 架构审计报告

> 审计时间：2026-12-08
> 审计人：架构规划师（会话 Lead）
> 范围：`muse-games/` 全仓，含 L0 共享服务、L1 三轴决策、L2 平台装配、工具链、安全边界、治理铁律落地情况
> 方法：静态代码走查 + 文档对照治理铁律 + 门禁脚本抽样运行

## 一、审计总评

**整体成熟度：架构设计 8.5/10 · 治理纪律 9/10 · 工程健康度 7/10**

这是一个设计**远超平均水平**的工程——四层架构（L0/L1/L2/L3）清晰、三轴解耦（智力×引擎×风格）正交、治理铁律机器化落地（契约 hash、确定性门禁、baseline 断言）。

但从 6.3GB 体量和 1992 个文件来看，**实际代码健康度与设计蓝图之间有可量化的 gap**。下面分「做得好的」「必须补的」「建议优化的」三类给出。

## 二、做得好的（继续保持）

### 1. 确定性修复（铁律 11 + 姊妹条）—— 血泪换真金

`endgame.js` 去 `Date.now()`、`belief.js` 去时钟闸门、`ai_mcts.js` 默认关 timeBudget —— 这三个点每一个都能让同 seed 复现。配套 `check_determinism.mjs` 还做了反向验证（注入时钟后应 6/12 FAIL），不是样子货。

### 2. 契约机制（铁律 13）

`L0_CONTRACT.json` 对 20 个共享文件做 SHA-256 登记，`check_contract.mjs` 一键核对。治理不再是口头约定，而是机器门禁。

### 3. 风格轴默认值分离

`DEFAULT_STYLE`（内核，`balanced`，脏值清洗目标）vs `DEFAULT_ROOM_STYLE`（平台，`aggressive`，业务选择）—— 刻意分离，`check_platform_style.mjs` J 组专门断言两者必须不同。这种「反直觉的正确」是架构成熟标志。

### 4. rollout 中立性定档

明确 MCTS rollout 不消费风格旋钮（固定 tier2/3），触发条件、验证要求写死。拒绝了「让风格更智能地影响世界模拟」这种听起来高级但会击穿解耦的诱惑。

### 5. 房间号防撞（`bumpRoomSeq`）

进程内自增 + 从历史 matches 和 suspended_rooms 双向抬升下界。有用户实测上报（2026-12-07）、有 `check_room_id.mjs` 验证。

## 三、必须补的（影响安全或生产可靠性）

### 🔴 严重：JWT Secret 在代码里硬编码默认值

`platform/auth.js` 第 4 行：

```js
export const SECRET = process.env.JWT_SECRET || 'muse-games-dev-secret-change-me';
```

**生产部署若忘了设 `JWT_SECRET`，攻击者能用这个公开的 secret 签发任意用户 token。** 没有启动时的 panic/告警、没有 CI 检查。

**建议**：加启动时校验——生产环境（`NODE_ENV=production`）下若 secret 为默认值，`process.exit(1)` 并报错。同时 `tools/check_deploy_safety.mjs` 跑一下。

### 🔴 严重：`/api/me` 路由绕开了 `requireAuth` 中间件

`auth.js` 里 `/api/me` 自己解析 JWT，不走统一的 `requireAuth`。意味着：
- 将来 `requireAuth` 升级（比如加设备会话校验），`/api/me` 不会自动吃到；
- 老 token 没有 `sid` 时，`/api/me` 永远放行，而其他路由会拦。

**建议**：`/api/me` 直接挂 `requireAuth` 中间件，和其他路由保持同一条路径。

### 🟡 中等：没有生产级测试，只有 `identify.test.js` 一个文件

`package.json` 里有 `"test": "node --test platform/**/*.test.js games/**/*.test.js"`，但实际只有 `games/guandan/identify.test.js`（17KB）。核心的 `ai_mcts`、`belief`、`endgame`、`ws.js` 消息路由、`lobby.js` 房间生命周期 —— 全**没有自动化测试**。

更尴尬的是：治理文档里说的「baseline 40 局 / 120 局」走的是 `tools/baseline.mjs`，它算**基准跑分**而非**单元测试**，也不进 `npm test`。一旦有人改了 `ai_mcts.cardPower` 没跑 baseline，CI 不会红。

**建议**：
1. 把 `check_contract` + `check_determinism` + `check_l0_modules` 这三道门禁纳入 `npm test` 前置；
2. 给 `endgame.js` 的节点预算边界、`belief.js` 的粒子衰减公式、`lobby.js` 的 `roomSeq` 抬升逻辑各写 1-2 个最小单元测试；
3. 考虑用 `node:assert` 给 `ws.js` 消息路由跑个 mock WebSocket 的集成测试。

### 🟡 中等：`ws.js` 没有 rate limit，也没有消息大小上限校验

`server.js` 给 HTTP 配了 `express.json({ limit: '256kb' })`，但 WebSocket 的 message handler 直接 `JSON.parse(raw)`，没校验 `raw.length`。恶意客户端能连 100 条 ws、每秒发几百条 JSON，打爆 event loop。

**建议**：在 `handleMessage` 入口加两层——
1. 每条 msg 大小上限（比如 16KB）；
2. 每个 userId 每秒消息数上限（比如 30 条），超限踢掉。

### 🟡 中等：`node_modules` 6.3GB 过大

只用了 `express/ws/jwt/bcryptjs/nodemailer` 五个包，`node_modules` 不可能 6.3GB。推测 value_net 训练数据、模型 JSON 或旧版本备份混在里面了。

**建议**：
```bash
du -sh muse-games/node_modules/* | sort -rh | head -20
find muse-games -name "*.bak*" -not -path "*/node_modules/*"
```
清理后加 `.gitignore` 把 `*.bak-*` 模式也列进去。

## 四、建议优化的（提升长期质量）

### 1. 平台层与内核层有隐式循环依赖

`ws.js` import 了 `../games/guandan/game.js`、`../games/guandan/engines/index.js`、`../games/guandan/capabilities.js`——平台直接消费内核具体实现类，没有抽象边界。以后引擎再变、风格旋钮再扩，每次内核改签名平台都要跟着编。

**建议**：L1 暴露统一的 `createEngine(engineId)` + `normalizeStyle(style, overrides)` 工厂，平台层只依赖这两个入口。成本低、收益大。

### 2. `db.js` 用 `node:sqlite`，但 `engines.node` 写的是 `>=18`

`node:sqlite` 从 Node 22.5 才稳定，20–22 是实验性的。跑 18/20 会报 `Cannot find module 'node:sqlite'`。

**建议**：改成 `engines: >=22.5`。或者退回 `better-sqlite3`（但 `node:sqlite` 零依赖是优势）。

### 3. 工具脚本命名不统一

`tools/` 下 80+ 个文件，有的 `_ai_mistake_patterns.mjs`（下划线前缀）、有的 `baseline.mjs`、有的 `vnet/ra_worker.sh`。

**建议**：按功能分成 `tools/gate/`（门禁类，应该进 CI）、`tools/bench/`（跑分基准）、`tools/train/`（模型训练）、`tools/diag/`（诊断分析）四组。日常只跑 `tools/gate/` 里的。

### 4. 文档归档策略好，但 L1-HANDOFF 可能成漂移源头

总纲说「双端 HEAD 以 `L1-HANDOFF.md` 为准」，但这个文件在 `docs/` 目录下。Git 的 HEAD 是 commit hash，不是 markdown 文件里的描述。如果有人改了代码但忘了同步 HANDOFF，"声称 HEAD" 和 "实际 HEAD" 就分叉了。

**建议**：在 HANDOFF 文件头加一条 `git log -1 --oneline` 的自动注入（pre-commit hook），让文档自己声明当前 commit。

### 5. 缺线上健康检查 Dashboard

现在 `/api/health` 只返回 `{ok:true}`。建议加：
- 当前活跃房间数（`lobby.rooms.size`）
- 封盘房间待恢复数
- 最近一局的 AI 引擎和档位（确认没跑错引擎）
- 契约状态快照（`check_contract` 离线结果缓存）

运维上能一眼看出「服务活着但 AI 在跑 v3net 实验版本」这种隐性故障。

## 五、审计结论速览

| 维度 | 评分 | 一句话 |
|---|---|---|
| 架构设计 | 8.5/10 | 四层 + 三轴解耦，正交边界清晰 |
| 治理纪律 | 9/10 | 铁律机器化，契约 + 确定性门禁齐全 |
| 安全 | 5/10 | JWT 默认 secret、`/api/me` 绕过鉴权、ws 无 rate limit |
| 测试覆盖 | 3/10 | 只有 identify 一个单测文件，三道门禁没进 CI |
| 工程整洁 | 7/10 | `.bak-*` 散落、`node_modules` 过大 |
| 生产就绪 | 6.5/10 | SQLite WAL 兜底一致性，能跑但没 dashboard |

**优先做**：JWT secret 启动校验 → `/api/me` 走中间件 → ws 加 rate limit → 三道门禁纳入 `npm test`。这四件一周内能收完。

## 六、变更记录

- 2026-12-08 · 首发。架构规划师审计产出。
