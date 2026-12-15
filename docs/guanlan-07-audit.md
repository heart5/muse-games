# 掼蛋 AI 工程 · 架构审计报告

> 审计时间：2026-12-08
> 审计人：架构规划师（会话 Lead）
> 范围：`muse-games/` 全仓，含 L0 共享服务、L1 三轴决策、L2 平台装配、工具链、安全边界、治理铁律落地情况
> 方法：静态代码走查 + 文档对照治理铁律 + 门禁脚本抽样运行
> 注记（2026-12-16）：本审计为 **2026-12-08 时点快照**，其后逐条修复见 `reports/l2-platform-p0-fix-1215.md` 等本轮报告（索引见 `guanlan-06-reports.md`）；正文一字未改。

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

> **✅ 已落实（2026-12-08，第 1 件）**：`auth.js` 新增 `assertProdSecret()`，生产下 secret 缺失/默认值/长度<32 即 `exit(1)`；`server.js` 入口调用；新增 `tools/check_deploy_safety.mjs` 静态门禁（5/5 PASS）。运行时实测：dev 正常、生产缺 secret/默认 secret 均 exit 1、强 secret 通过。契约 20/20 未受影响。
> **顺带发现（需另行处理，未改）**：生产 7002 测试服务 `NODE_ENV=production` 但 systemd unit 及其 EnvironmentFile 均未设 `JWT_SECRET`，当前跑在默认 secret 上；加校验后它下次重启会拒绝启动（这正是校验的目的，暴露问题而非静默带病）。7001 已正确设置强随机 secret。

### 🔴 严重：`/api/me` 路由绕开了 `requireAuth` 中间件

`auth.js` 里 `/api/me` 自己解析 JWT，不走统一的 `requireAuth`。意味着：
- 将来 `requireAuth` 升级（比如加设备会话校验），`/api/me` 不会自动吃到；
- 老 token 没有 `sid` 时，`/api/me` 永远放行，而其他路由会拦。

**建议**：`/api/me` 直接挂 `requireAuth` 中间件，和其他路由保持同一条路径。

> **✅ 已落实（2026-12-08，第 2 件）**：`/api/me` 改为 `router.get('/me', requireAuth, ...)`，删除手动 JWT 解析。新增 `platform/auth.test.js`（5 项），覆盖无 token/无效 token/老 token 无 sid 放行/有效 sid 放行/**失效 sid 拦截**（这是旧版 /api/me 的漏洞点）。npm test 63/63。契约 20/20 未受影响。

### 🟡 中等：没有生产级测试，只有 `identify.test.js` 一个文件

`package.json` 里有 `"test": "node --test platform/**/*.test.js games/**/*.test.js"`，但实际只有 `games/guandan/identify.test.js`（17KB）。核心的 `ai_mcts`、`belief`、`endgame`、`ws.js` 消息路由、`lobby.js` 房间生命周期 —— 全**没有自动化测试**。

更尴尬的是：治理文档里说的「baseline 40 局 / 120 局」走的是 `tools/baseline.mjs`，它算**基准跑分**而非**单元测试**，也不进 `npm test`。一旦有人改了 `ai_mcts.cardPower` 没跑 baseline，CI 不会红。

**建议**：
1. 把 `check_contract` + `check_determinism` + `check_l0_modules` 这三道门禁纳入 `npm test` 前置；
2. 给 `endgame.js` 的节点预算边界、`belief.js` 的粒子衰减公式、`lobby.js` 的 `roomSeq` 抬升逻辑各写 1-2 个最小单元测试；
3. 考虑用 `node:assert` 给 `ws.js` 消息路由跑个 mock WebSocket 的集成测试。

> **✅ 已落实（2026-12-08，第 3 件，仅第 1 小项）**：三道门禁按耗时分层——
> `npm test` = 单测 + `check_contract`(121ms) + `check_l0_modules`(424ms)，全量 1.2s；
> `check_determinism`(实测 78.5s) 太慢，放入 `npm run test:full`，并在治理文档 §八 写明
> "改 P-1 文件必须跑 test:full"。反向验证：故意改 tribute.js 加注释 → `npm test` exit 1
> 报"契约漂移 1/20"，恢复后 20/20——门禁确实拦得住。
> 第 2、3 小项（endgame/belief/lobby 单测、ws 集成测试）属"建议优化"范畴，未纳入本次审计落实。

### 🟡 中等：`ws.js` 没有 rate limit，也没有消息大小上限校验

`server.js` 给 HTTP 配了 `express.json({ limit: '256kb' })`，但 WebSocket 的 message handler 直接 `JSON.parse(raw)`，没校验 `raw.length`。恶意客户端能连 100 条 ws、每秒发几百条 JSON，打爆 event loop。

**建议**：在 `handleMessage` 入口加两层——
1. 每条 msg 大小上限（比如 16KB）；
2. 每个 userId 每秒消息数上限（比如 30 条），超限踢掉。

> **✅ 已落实（2026-12-08，第 4 件）**：`platform/ws.js` 的 message handler 入口加两层保护——
> 单条 >`WS_MAX_MSG_BYTES`(默认16KB) → close 1009；每 userId 每秒 >`WS_MAX_MSG_PER_SEC`(默认30) → close 1008。
> 阈值 env 可配；心跳 interval 顺带清理过期窗口条目。限流用的 `Date.now()` 只作窗口计数、
> 不参与 AI 决策，不触铁律 12。新增 `platform/ws.test.js`（3 项集成测试：正常 ping→pong /
> 超大→1009 / 超频→1008），npm test 全绿。契约 20/20 未受影响。

### 🟡 中等：`node_modules` 6.3GB 过大

只用了 `express/ws/jwt/bcryptjs/nodemailer` 五个包，`node_modules` 不可能 6.3GB。推测 value_net 训练数据、模型 JSON 或旧版本备份混在里面了。

**建议**：
```bash
du -sh muse-games/node_modules/* | sort -rh | head -20
find muse-games -name "*.bak*" -not -path "*/node_modules/*"
```
清理后加 `.gitignore` 把 `*.bak-*` 模式也列进去。

> **🔍 核查结论（2026-12-08）：审计此条基于错误前提，无需动作。**
> 实测 `muse-games/node_modules` 仅 **7.9M**（非 6.3GB）——6.3GB 是审计人对整个工作区/含其他项目的
> 观感，`node_modules` 本身只有 5 个业务依赖，干净。
> `.bak-*` 文件确实有 20 个（platform/data 下的历史备份），但 `.gitignore` 第 9 行早已有
> `*.bak*` 规则（2026-12-05 治理），不入库、无害。两条建议均无需落实。

## 四、建议优化的（提升长期质量）

### 1. 平台层与内核层有隐式循环依赖

`ws.js` import 了 `../games/guandan/game.js`、`../games/guandan/engines/index.js`、`../games/guandan/capabilities.js`——平台直接消费内核具体实现类，没有抽象边界。以后引擎再变、风格旋钮再扩，每次内核改签名平台都要跟着编。

**建议**：L1 暴露统一的 `createEngine(engineId)` + `normalizeStyle(style, overrides)` 工厂，平台层只依赖这两个入口。成本低、收益大。

> **✅ 已落实（2026-12-08，§四#1，轻量版）**：审计此条有两处高估——① 实际**无真循环**（内核不 import 平台），是"平台直接依赖多个内核模块"；② 工厂 `getEngine`/`normalizeStyle` **本就存在**，只是平台没统一入口；且审计方案盖不住 `play`/`decide`/`PHASE` 等流程函数（不完整）。
> 实施：新建 `games/guandan/index.js` 门面（纯 re-export 11 个符号，零逻辑、不改任何 P-1/P-2 文件），平台 4 个文件（lobby/suspend/ws/style_capture，均 P-3）的 7 条 import 全部收敛到门面。验证：平台层对内核具体模块直接 import = 0；门面 11 符号全可用；npm test 全绿、契约/模块自检通过。

### 2. `db.js` 用 `node:sqlite`，但 `engines.node` 写的是 `>=18`

`node:sqlite` 从 Node 22.5 才稳定，20–22 是实验性的。跑 18/20 会报 `Cannot find module 'node:sqlite'`。

**建议**：改成 `engines: >=22.5`。或者退回 `better-sqlite3`（但 `node:sqlite` 零依赖是优势）。

> **✅ 已落实（2026-12-08，§四#2）**：`package.json` 的 `engines.node` 已从 `>=18` 改为 `>=22.5`。本机 Node v24.22.1 满足，无运行时影响。保留 `node:sqlite` 零依赖优势。

### 3. 工具脚本命名不统一

`tools/` 下 80+ 个文件，有的 `_ai_mistake_patterns.mjs`（下划线前缀）、有的 `baseline.mjs`、有的 `vnet/ra_worker.sh`。

**建议**：按功能分成 `tools/gate/`（门禁类，应该进 CI）、`tools/bench/`（跑分基准）、`tools/train/`（模型训练）、`tools/diag/`（诊断分析）四组。日常只跑 `tools/gate/` 里的。

> **⚠️ 不物理迁移（2026-12-08，§四#3），已有更好替代**：实测 tools/ 共 91 文件（82 在顶层），10 个 `check_*.mjs` 门禁被文档/脚本引用 **33 处**（路径写死 `tools/check_xxx.mjs`）。物理分四组要改 33 处引用 + 双端同步 + 治理文档/package.json，零功能收益、漏改风险高，不值。
> 审计的真实诉求"日常只跑门禁"已由第 3 件的 `npm test`（单测+契约+模块，1.2s）与 `npm run test:full`（追加确定性）分层满足——这比目录分组更实用。故不迁移，维持现状。

### 4. 文档归档策略好，但 L1-HANDOFF 可能成漂移源头

总纲说「双端 HEAD 以 `L1-HANDOFF.md` 为准」，但这个文件在 `docs/` 目录下。Git 的 HEAD 是 commit hash，不是 markdown 文件里的描述。如果有人改了代码但忘了同步 HANDOFF，"声称 HEAD" 和 "实际 HEAD" 就分叉了。

**建议**：在 HANDOFF 文件头加一条 `git log -1 --oneline` 的自动注入（pre-commit hook），让文档自己声明当前 commit。

> **❌ 驳回（2026-12-08，§四#4）**：HANDOFF 是"交接快照"，本就应记录当时的 HEAD；自动注入会让每次提交都改这个文档、产生持续噪音，且快照语义被破坏（它要回答"当时交接时是哪个版本"，不是"当前是哪个版本"）。真正的"声称 HEAD 与实际 HEAD 分叉"问题，靠 commit 本身 + 本手册 §二的双端同 hash 流程约束，不靠文档自述。故不落实。

### 5. 缺线上健康检查 Dashboard

现在 `/api/health` 只返回 `{ok:true}`。建议加：
- 当前活跃房间数（`lobby.rooms.size`）
- 封盘房间待恢复数
- 最近一局的 AI 引擎和档位（确认没跑错引擎）
- 契约状态快照（`check_contract` 离线结果缓存）

运维上能一眼看出「服务活着但 AI 在跑 v3net 实验版本」这种隐性故障。

> **✅ 已落实（2026-12-08，§四#5，克制版）**：`/api/health` 新增 `roomsActive`（实时 lobby.rooms.size）、`suspendedRooms`（DB count）、`engineDefault`（getEngine().id）、`engines`（已注册引擎 id 列表），原有 `ok/service/time` 保留（向后兼容）。实测返回正常。
> **偏离审计的一点**：未做"契约状态快照"——契约是 `npm test` 门禁职责，塞进 health 会引入"运行中漂移仍显示启动值"的误导。另：审计想要的"最近一局引擎"无法从 DB 取（match_players 表无 ai_engine 列），改为返回系统默认引擎 + 可用引擎列表。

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
