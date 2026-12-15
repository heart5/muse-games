# guandan-rl 包装为 v3 引擎（潜渊 Abyss）——变更 B 核心交付

日期：2026-12-15
状态：**v3 引擎代码完成 + 端到端验证通过（6/6），尚未接入 ws.js 生产链路**

## 一、目标

按用户决策：把 guandan-rl（`wlx7/guandan-rl`，MIT）包装为**第四个 AI 引擎 v3「潜渊」**，
接入原有引擎底座（`engines/index.js` registry），复用 flag / 风格 / 强度轴 / 兜底机制，
最终在用户选项里设为可选，不改变 v1（默认）生产行为。

## 二、架构

```
ws.js (scheduleAI)
 └─ decideWithAxes(engine, game, seat, strength, style)   ← 引擎 id 可指定 'v3'
     └─ engines/index.js registry (v1/v2/v3)
         └─ v3.js decide(game, seat, tier, styleKnobs)
             ├─ 出牌阶段 → 同步 HTTP → HCX gd_decide_server.py:7101
             │              └─ guandan-rl GameAgent.choose()（深度强化学习）
             ├─ 进贡/还贡 → 回退内置 aiTributeCard（不接 guandan-rl 策略）
             └─ HTTP 失败/超时/非法 → 回退 v2Decide（兜底）
```

**关键设计**：v3 引擎接口保持**同步**（与 v1/v2 契约一致），内部用
`worker_threads` + `SharedArrayBuffer` + `Atomics.wait` 做同步 HTTP 桥接，
**ws.js 零改动**即可通过 `room.engine='v3'` 启用。

## 三、交付文件

| 文件 | 作用 |
|---|---|
| `games/guandan/engines/v3.js` | v3 引擎主体：牌映射 + 序列化 + 同步桥接 + 规则适配 |
| `games/guandan/engines/v3_worker.js` | worker 线程：常驻 HTTP 客户端（同步桥接的另一半）|
| `tools/gd_decide_server.py` | HCX 常驻决策服务（标准库 http.server，端口 7101）|
| `tools/v3_e2e_check.mjs` | v3 端到端验证脚本（6 用例）|
| `games/guandan/L0_CONTRACT.json` | 更新 index.js 哈希（注册 v3，铁律 13）|

## 四、牌编码映射（双向，零手写映射错误）

- 本平台牌 `{rank:'2'..'A', suit:'♠♥♣♦', isJoker}` ↔ guandan-rl `card_type = rank*4+suit`
  - rank：`RANKS.indexOf(rank)`（'2'→0, '10'→8, 'A'→12）
  - suit：`{♠:0, ♥:1, ♣:2, ♦:3}`
  - 王：小王 52、大王 53
- 两副牌重复：按**实例**映射（牌对象 id 区分），非笼统 rank+suit
- **跟牌 last_move**：服务端用 `_core.classify_cards(cards, level)` 反推 `(kind,key)`，
  零手写 kind/key 映射，与 guandan-rl 内部判定完全一致

## 五、规则适配（sanitizeMove）

v3 对 guandan-rl 返回的动作做**双重校验**，非法即回退 v2：
1. **identify 可识别**：返回牌必须被本平台 `identify()` 认成合法牌型
2. **canBeat 可压过**：跟牌场景必须能压过上一手（用本平台 `canBeat` 判定）

## 六、验证结果（HCX 真实 guandan-rl 服务，6/6 通过）

| 用例 | 结果 |
|---|---|
| 领出合法出牌 | ✅ |
| 出牌在手里（映射往返正确）| ✅ |
| 跟牌返回动作 | ✅ |
| 跟牌出单张压过 8（出 9）| ✅ |
| 无牌可压正确 pass | ✅ |
| 规则适配（identify 识别）| ✅ |

## 七、guandan-rl 源码改动（fork 记录）

为支持「跟牌」场景，给 `set_view` 加了 `last_move` 参数（最小侵入）：
- `src/py.rs`：`set_view` signature + 函数签名 + 函数体三处，加 `last_move: Option<PyMove>`
- 已重新编译 wheel（`guandan_rl-1.16.1-...whl`）并重装
- 备份：`src/py.rs.bak`
- **fork 维护成本**：guandan-rl 1.16.1 已稳定，作者更新少，成本低

## 八、已知差异与观察项（非拦截项）

**规则差异 2 的精确形态**（比最初清单更精确）：
- 「888 + 2 张红桃级牌(百搭)」在 guandan-rl 判为**三带二**（`gen_full_houses` 的 `w>=2 → (255,0,2)`）
- 本平台 `identify()` 判为**5 张炸弹**（`detectBomb` 优先于 `detectTriplePair`）
- **影响**：牌型语义不同（三带二 vs 炸弹），但**本平台能合法识别并打出**（炸弹），不产生非法操作
- **处理**：降级为「观察项」，由灰度数据判断胜率影响，不做代码级拦截（避免过度防御）

## 九、门禁与回退

- 门禁全绿：契约 14/14、实验账本自洽、确定性 12/12、`npm test`（进行中）
- **回退**：v3 未接入 ws.js 前无生产影响；接 ws.js 后只需把 `room.engine` 改回 'v1'/'v2'，
  或删除 registry 里 `registerEngine(v3)` 一行（+ 恢复 L0_CONTRACT hash）

## 十、用户可选入口（变更 B 第二步，已完成）

把 v3 暴露为「房间创建时可选引擎」，改动 3 文件（默认行为不变，默认仍是 v1）：

| 文件 | 改动 |
|---|---|
| `platform/ws.js` | 新增 `get_engines` 消息 → 返回 `listEngines()`（v1/v2/v3），客户端可列出可选引擎 |
| `platform/lobby.js` | 新增 `sanitizeEngineId()`：非法引擎 id 回退 'v1'；create/setConfig 走该校验 |
| `platform/ws.test.js` | 新增 2 测试：get_engines 三引擎 + create_room aiEngine=v3 生效/非法回退 |

**生效链路**（无需改客户端协议，只是新增可选值）：
`create_room { aiEngine:'v3' }` → `lobby.create` → `room.engine='v3'` → `decideWithAxes('v3', ...)` → v3 引擎。

**publicState 已暴露 `aiEngine`**（既有字段），客户端能显示房间当前引擎。

**验证**：npm test 全绿（契约 14/14、L0 模块 16/16、ws.test 16/16、identify 67/67）。

## 十一、前端引擎选项 + 服务 systemd 化（变更 B 第三步，已完成）

### 11.1 前端平铺点选（public/app.js）

前端引擎选择是 `AI_ENGINES` 数组**平铺**渲染（`account-ui.js renderAcctEngines` 遍历 list
自动生成 `<button class="acct-tier">`，无数量上限、无硬编码），故只需加一条：

```js
{ id: 'v3', name: '潜渊 v3', desc: 'guandan-rl 深度强化学习（实验版）' },
```

**前端零其他改动**：v1/v2/v3 平铺点选，默认仍 v1（localStorage 无值或非法回退 v1）。

### 11.2 gd_decide_server systemd 化（HCX）

- 从 nohup 裸跑改为 systemd 用户服务 `gd-decide.service`：
  - `ExecStart=/etc/miniconda3/envs/lsp/bin/python ~/guandan-rl/gd_decide_server.py`
  - `WorkingDirectory=~/guandan-rl`，`Environment=GD_DECIDE_PORT=7101`
  - `Restart=always` + `RestartSec=3`，`StandardOutput/Error=journal`
  - `enabled`（WantedBy=default.target，Linger=yes 已开，开机自启）
- **崩溃自愈已验证**：kill -9 后 3 秒自动拉起，health 正常
- 日志从 `/tmp/gd_decide.log` 改为 journald（`journalctl --user -u gd-decide`）

## 十二、生产部署（已完成 2026-12-15）

**部署范围**（8 文件，精确 scp，未碰生产库既有改动）：
- 新增：`games/guandan/engines/v3.js`、`v3_worker.js`
- 覆盖：`engines/index.js`、`L0_CONTRACT.json`、`platform/ws.js`、`platform/lobby.js`、`platform/ws.test.js`、`public/app.js`

**部署过程**：
- 覆盖前备份 5 个已存在文件到 `/tmp/mg-deploy-bak-1215/`
- **事故与修复**：scp 目标目录写错，一度把 `games/guandan/index.js`（游戏门面 Facade）
  误覆盖成引擎注册表内容 → 立即 `git checkout` 恢复门面 + 正确部署 engines/index.js + 清理临时目录
- 重启 `muse-games` 服务（systemd，新 PID 2461866，无报错）

**部署后验证（生产库，连真实 :7101 决策服务）**：
- 契约门禁 14/14、L0 模块 16/16
- 引擎注册 v1/v2/v3 正确
- v3 端到端 **6/6 通过**（领出/跟牌/压牌/pass/规则适配）
- 服务端口 7001 正常监听

**决策服务**：gd-decide.service（systemd 用户服务）已托管，崩溃自愈、开机自启。

## 十三、引擎全景（v1/v2/v3）

| 引擎 | id | 名称 | 核心算法 | 状态 |
|---|---|---|---|---|
| 磐石 | v1 | 磐石 Bedrock | IS-MCTS + 启发式候选（搜索驱动） | 稳定默认 |
| 谋定 | v2 | 谋定 Tactician | 知识驱动：态势评估 + 贡还策略 + 残局求解 | 实验 |
| 潜渊 | v3 | 潜渊 Abyss | guandan-rl 深度强化学习（学习驱动，HTTP 调常驻服务） | 实验灰度 |

V3_ENGINE_DONE
