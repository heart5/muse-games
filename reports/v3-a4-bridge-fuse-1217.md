# v3 HTTP 桥接契约定性（A4）+ 故障熔断器（2026-12-17）

> 状态：**已完成**。本报告 = A4「v3 HTTP 桥接收敛为『出牌决策』单一积木 + 契约定性文档」
> + A4 配套的故障熔断器（GD_V3_FUSE）。方案 A 批次，用户 2026-12-17 拍板。
> 定性结论先行：**v3 桥接是『引擎积木』不是『底座积木』——它把 guandan-rl 服务封装成与
> v1/v2 同签名的同步 decide()，平台与 ws.js 完全不感知其异步性。**

## 一、桥接契约定性（A4 本体）

### 1.1 积木归属

| 层 | 归属 | 依据 |
|---|---|---|
| 桥接层 `engines/v3.js` + `v3_worker.js` | **引擎积木（P-3）** | 不进 L0 契约（`L0_CONTRACT.json` 只含 `engines/index.js` 工厂）；改动走引擎自有门禁，与 v1/v2 同级 |
| 服务端 `tools/gd_decide_server.py` | **v3 私有伴生工具** | 随 muse-games 仓库走，但只在 HCX 常驻（systemd `gd-decide.service`），集群节点不部署 |
| RL 本体（HCX `~/guandan-rl`） | **外部派送代码，muse-patch 分支纳管** | `53f9534`（set_view 5 参数）已固化 patch + tag；上游 `e1a27d8` |

### 1.2 接口契约（冻结口径，改动须走引擎门禁）

**对平台暴露（同 v1/v2，平台零感知）**：

```
decide(game, seat, tier=2, styleKnobs?) → { action:'play', cards, info } | { action:'pass' } | { action:'tribute', card, reason }
decideTribute(game, seat) → null   // 贡还阶段恒 null，ws.js 走内置 aiTributeCard
```

- **同步外观不变量**：decide() 是同步函数，平台/ws.js 不知道背后是 HTTP+Atomics.wait
  （治理红线：「界面亮着=托管打出」依赖同步语义，禁异步化，roadmap §五 P3）。
- **风格轴**：`styleKnobs` 参数被透传给 v2 回退路径，但 **RL 主路径不消费**
  （`V3_CAPABILITIES.mctsProfileConsumed=false` 已声明）；B2 若立项须改此声明。

**对 RL 服务的私有协议（v1.1，2026-12-16 阶段2 扩展）**：

```
POST http://$GD_DECIDE_HOST:$GD_DECIDE_PORT$GD_DECIDE_URL   (默认 127.0.0.1:7101/decide)
body: { level:int, current:int, hands:[[ct..]x4], last:[ct]|null,
        history:[[seat,[ct..]]..]|缺省, played:[[ct..]x4]|缺省,
        lastPlayer:int|缺省, passes:int|缺省, finished:[int]|缺省 }
resp: [kind:int, key:int, [ct..]]    // kind=0 → pass
```

- `history` 等 5 个可选字段是阶段2 追加（GD_V3_HISTORY 默认开）；缺省 = 旧清零语义，
  服务端向后兼容（muse-patch `53f9534` 的 set_view 可选参数）。
- card_type 编码 = `rank*4 + suit`（0..52），王 52/53；双向映射唯一真源 = v3.js 的
  `cardToType`/`typeToCards`（花色序从 L0 `rules.SUITS` 派生，A1）。
- kind/key 反推由服务端 `classify_cards` 完成，客户端零手写映射——**协议不传 kind/key
  的历史条目**，这是两侧解耦的关键设计。

### 1.3 失败语义（三层回退链，冻结）

```
出牌阶段 decide()
  ├─ 进贡/还贡 → 内置 aiTributeCard（不接 RL）
  ├─ payload 无效（level 非法等） → v2
  ├─ [熔断开启且 fuseOpen()]     → v2（快速回退，不发起 HTTP）★本批新增
  ├─ syncDecide → null（超时 6s / HTTP 错 / JSON 解析失败 / 响应截断） → v2
  ├─ sanitizeMove → null（identify 不认 / 压不过上一手 / 牌找不回） → v2   ← 规则适配，非故障
  └─ 合法动作 → 直接采用
```

- 传输层失败与规则性回退**语义分家**：前者算故障（熔断计数），后者是正常适配（不计数）。
- 6s 超时 = `Atomics.wait` 上限；worker HTTP 超时 5s 先行（REQ_TIMEOUT_MS）。

## 二、故障熔断器（GD_V3_FUSE，默认开）

### 2.1 痛点

v3 是默认引擎后，决策服务一旦不可用（HCX 重启/网络断/服务崩），**每个 AI 决策都要干等
满 6s 超时才回退 v2**，且 Atomics.wait 同步阻塞主线程——6 房间在线 = 主线程卡 36s 的
体验雪崩（v3 全局单 worker 本就串行化）。此前唯一缓解是 systemd Restart=always，只管
服务侧自愈，客户端侧每次决策仍硬试。

### 2.2 机制（纯计数，零时钟）

| 项 | 值 | 说明 |
|---|---|---|
| 阈值 `FUSE_THRESHOLD` | 连续 2 次传输失败 | ≥2 区分偶发抖动与服务宕；模块级状态跨房间共享 |
| 半开探测 | 每 10 次决策放行 1 次 | 熔断期间 `decisions % 10 === 0` 放行真实请求，成功即全复位（零时钟取模，无定时器） |
| 计数范围 | 仅传输层失败 | sanitizeMove 规则性拒绝**不**计数（正常适配非故障） |
| 复位 | 任一成功（含探测） | failures=0, decisions=0 |
| 关闭 | `GD_V3_FUSE=0` | 回到每次硬试 6s 的旧行为（逐字节等价） |

**确定性红线对齐**：不用 `Date.now()`（L1-HANDOFF §5 决策路径禁墙上时钟），
全部用请求计数 + 取模；同 seed 跨负载行为一致。

### 2.3 正常路径零改动证明

服务健康时：首次 decide `fuseOpen()` → `failures(0) < 2` → false，与改动前唯一差异是
一次整数比较与一次布尔判断（无 I/O、无时钟、无 RNG）→ **决策序列逐字节等价**。
故障路径才是行为改变：第 3 次起不再发 HTTP，直接走 v2 回退。

### 2.4 验证（免棋力 A/B，铁律 15）

1. **单测四态**（`v3.test.js` 新增 4 用例）：关闭（=0 每次都发）、开且未达阈值（正常发）、
   达阈值（快速回退不发 HTTP）、半开探测（第 10 次放行且成功后复位）。
2. **故障注入实测（2026-12-17 01:0x，GD_DECIDE_PORT=17999 不存在端口）**：
   决策 1 = 6043ms、决策 2 = 6028ms（未达阈值，各硬等 6s 超时）；
   **决策 3 = 9ms、决策 4 = 9ms**（熔断开启，快速回退 v2 本地决策）。
   4 连决策总耗时 12.1s vs 旧行为 24s——持续故障下延迟减半且稳态毫秒级，
   多房间串行放大效应同比例消除。
3. **端到端**：`GD_DECIDE_PORT=17101`（SSH 隧道）下 `tools/v3_e2e_check.mjs` **6/6 通过**。
   过程复现并坐实上批记录的假阴性坑：不带 GD_DECIDE_PORT 时 e2e 打本机 7101（不存在）
   → 超时回退 v2 → 「无牌可压应 pass」用例因 v2 把 `lastPlay.info=null` 当领出而 FAIL。
   深挖确认：RL 服务直打相同 payload 正确返回 pass（`[0,0,[]]`），引擎无缺陷，
   是 e2e 必须显式带隧道端口——已在该报告与 HANDOFF 记录，供后人免踩。
4. 契约 14/14、L0 16/16、单测 **278/278**（274+4 熔断器）、确定性 **12/12**（决策路径零时钟证明）、账本 strict 过（46 条/41 flag）。

## 三、改动清单

| 文件 | 改动 | 性质 |
|---|---|---|
| `games/guandan/engines/v3.js` | 熔断器状态机（fuseOpen/fuseRecord）+ decide 接线 + 测试出口导出 | 故障路径新增，正常路径零改动 |
| `games/guandan/v3.test.js` | +4 用例（四态覆盖） | 测试 |
| `dsh.experiments.json` | +v3-fuse 条目（pairing=none，结构性） | 账本 46 条 |
| `tools/check_experiments.mjs` | 权威清单 +GD_V3_FUSE（41） | 门禁同步 |
| `dsh.cluster.json` | 5 处 envPassthrough +GD_V3_FUSE | 集群透传（=0 对照可复现） |
| `docs/L1-HANDOFF.md` §7 / `docs/guanlan-03-axes.md` | 现状快照同步 | 文档 |
| `reports/` | 本报告（A4 定性 + 熔断器收口） | 落纸 |

**不改**：`v3_worker.js`（传输层原样）、`L0_CONTRACT.json`（v3 不在契约）、生产 env
（默认即开启，无需 drop-in 改动）。

## 四、结论与遗留

- A4 完成 → **v3 纳管 A 类 5/5 全部收口**（A1 校验复用 / A2 profile+能力声明 /
  A3 专属单测 / A4 本批 / A5 env 归口）。
- 熔断器默认开，生产部署即生效；`GD_V3_FUSE=0` 保留复现旧行为的对照能力。
- **B 类候选仍是独立项**（B2 风格进 RL / B3 L0 候选复评 / B4 超时回退阈值），
  均需 ≥400 对镜像 A/B，不在本批。
- 已知边界：熔断状态是模块级、进程内——server 重启后从零计数；多进程（集群节点各自
  跑 worker）天然各自熔断，语义正确。

## 五、证据锚点

- 桥接实现：`games/guandan/engines/v3.js`（syncDecide/fuse 段）、`v3_worker.js`（协议注释）。
- 服务端：`tools/gd_decide_server.py`（decide 主流程 / classify_cards 反推）。
- 服务自愈：systemd `gd-decide.service`（Restart=always + 开机自启）。
- 历史背景：`reports/v3-design-1215.md`（上线设计）、`reports/v3-stage2-history-1216.md`（阶段2）。
- 路线依据：`reports/mcts-optimization-roadmap-1216.md` §五 P3 顺序（A3/A1/A2/A5 → A4 → B1 单独立项）。
- 确定性红线：`docs/L1-HANDOFF.md` §5（决策路径禁 Date.now()）。

V3_A4_FUSE_DONE
