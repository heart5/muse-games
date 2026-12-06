# L1 技术档案：风格轴校准与采集体系（2026-12-06）

> 本文件是 **L1 系列（风格轴）的技术单一来源**，记录立项依据、已落地改动、被证伪的方案、
> 采集体系设计与踩坑史。规则层口径见 `guandan-l0-governance.md`；施工入口见 `L1-HANDOFF.md`。
> 阅读顺序建议：先 §1 结论 → §3 现状 → 要动手时看 §5 采集体系。

---

## 1. 一页结论（TL;DR）

| 问题 | 结论 |
|---|---|
| 风格旋钮（bombFloor/blockAt/teamplay/thrift/noise）现在生效吗？ | **balanced 恒等（空覆盖）；aggressive/conservative 仍是空占位，线上三风格行为相同** |
| 为什么还没填值？ | 四类错牌数据（570/99/699/219）**缺「AI 当时的候选/选择」与「人类选择」与「档位」**，算不出吻合率。填任何值都是猜，违反铁律 4 |
| 期间还修了什么？ | **MCTS 候选种子档位解耦**（`f83a7b1`，已上线）：tier4/5 的候选启发式不再被硬编码成 tier3 |
| 采集怎么做的？ | **采集端纯记录（零决策）+ 离线隔离子进程扫描**（`0cf9f6f`，已上线） |
| 什么方案被证伪了？ | **在线旋钮扫描**：整局零污染验证 4/5 FAIL，会污染真人局 AI 行为 |

---

## 2. 立项依据与数据现状（第 0 步的答案）

### 2.1 四类错牌数据实际在哪

| 类别 | 握手数 | 文件 | 实际条数 | AI 间口径 |
|---|---|---|---|---|
| ① 不顶下家 `noTop` | 570 | `muse-games/data/ai-patterns.json` | 570 | gap≤2=224、下家剩≤4=102 |
| ② 炸战浪费 `bomb_waste` | 99 | `data/replay-1205.json` → `events[kind=bomb_waste]` | 125（AI 95） | 真能替换的仅 17/95 |
| ③ 队友互抢 `partnerSteal` | 699 | `data/ai-patterns.json` | 808（AI 699） | 炸弹 102 / 非炸弹 597 |
| ④ 该压不压 `no_block` | 219 | `data/replay-1205.json` → `events[kind=no_block]` | 275（AI 208） | oppLeft 0–8 分布 |

源是生产回放快照 `data/replay-1205.json`（`db: /tmp/muse-readonly-1205.db`，206 局 / 157 成功回放 / 400 events）。
**该 sqlite 快照在本机已不存在**，只能读派生 JSON。

### 2.2 为什么这四类数据不能用于校准（决定性证据）

1. **没有人选择**：只有 `human: bool` 标记，没有记录真人那一手实际出了什么牌。
2. **没有 AI 选择/候选**：只有事后判定标签（`used`/`alt`/`power`），没有候选集与打分。
3. **没有档位/引擎**：两份文件全文检索 `tier|strength|engine` **0 命中**；`deals[]` 也无。
   线上房间默认 `aiTier=4 / v1`，回放大概率只代表一条 tier4 线。
4. **语义对不上**：
   - `bombFloor`：炸弹浪费 95 条中 **95 条的"备选"本就不是散牌**（小王/大王/对2），真正可替换仅 17 条
     → 数据证明不了该往哪边调阈值；
   - `blockAt`：AI 漏拦 208 条中，手牌 11+ 的 71 条、≤5 的仅 4 条，是"持大牌通关"形态
     → 阈值调高救不了，**方向相反**；
   - `teamplay`：缺"队友当时是否领出/队友剩几张"字段，无法归因；
   - `thrift` / `noise`：**零样本**。

**结论**：`L1-4_BLOCKED_DATA`。按指令「数据不存在或不可读就停下，不要用替代方式凑数」处理。

---

## 3. 已落地的两个改动

### 3.1 MCTS 候选种子档位解耦（`f83a7b1`）

**问题**：`ai_mcts.js` 的候选启发式硬编码 `heuristicDecide(game, seat, 3, styleKnobs)`。
tier4/5 走 MCTS 时，候选种子永远按 **tier3** 的 CFG 打分，
tier4 的 `bombFloor=0.80/countCards/tieEps=8`、tier5 的 `thrift=0.2/tieEps=12` 被静默丢弃。

**改动**（两处，最小可逆）：
- `ai.js`：抽出 `decideWithCfg(game, seat, cfg, styleKnobs, tier)`，`decide` 保留原入口转调；
  MCTS opts 增加 `brainTier` + `seedCfg`（**剥掉 mcts 字段**）。
- `ai_mcts.js`：新增 `seedCfgFor(tier)`、`heuristicDecideWithCfg`（本地重放风格覆盖）。

**必须记住的陷阱**：
> ❌ 绝不能把 tier4/5 直接传给 `heuristicDecide`：`CFG[4/5].mcts === true`，会让候选种子
> 再进一次 MCTS → `decide → decideMCTS → decide …` **无限递归，栈溢出**。
> tier3 之所以"碰巧安全"，正因为它 `mcts:false`。正解是 `seedCfgFor` 剥离 mcts 后取该档的值。

**验证**：
| 证据 | 结果 |
|---|---|
| 候选种子差异率 | tier4 110/300 (36.7%)、tier5 119/300 (39.7%) — 改动真实生效 |
| tier4 配对镜像 A/B | **400:400 = 50.0%**（95% CI 46.5–53.5） |
| tier5 配对镜像 A/B | **397:403 = 49.6%**（95% CI 46.2–53.1） |
| 空对照 | 45.8%（50%±10 内） |
| 归属自检 | 互补和 100%、探针座位归属 ✅ |
| baseline 120 局（集群） | 新行为 **40.8% PASS**、旧行为 40.0%（同批 seed） |

**解读**：差异 37–40%，但胜率恰好 50% —— 这是**强度中性的等价修复**（行为归属正确，AI 不强不弱），
符合治理 §28 正交性判据。

### 3.2 风格校准采集体系（`0cf9f6f`）

见 §5。核心：采集端**纯记录**、离线**隔离子进程**扫描。

---

## 4. 被证伪的方案（务必不要再试）

### 4.1 在线旋钮扫描 —— 整局零污染 4/5 FAIL

**做法**（已撤销）：在 `scheduleAITurn` 生成建议前，抓 RNG 游标 → 在**同一进程**里对 5 旋钮 × 候选值
各跑一次 `decideWithCfg` → `restoreRngTo` 恢复游标 → 再跑真正建议。

**结果**：单步验证通过，但**整局对比 5 局中 4 局决策全变**（首手即分叉）。
根因：`restoreRngTo` 只能回退随机数序列，回退不了决策产生的**其他副作用**
（信念状态、探针、缓存等）；这些副作用随局推进累积。

**教训**：handoff §5 早已写明「全局探针（belief 等）随局推进单调增长：对局级比较必须两条独立对局
走同一条探针轨迹」。**任何插入真人局决策路径的"扫描/对比"都危险，必须移出进程。**

### 4.2 RNG 快照钩子（改 P-1 `ai.js`）—— 已撤销

为支撑 4.1 而加的 `enableRngSnapshot/rngCursor/restoreRngTo`（默认关闭、逐字节等价已验证）。
既然 4.1 作废，钩子失去用途，**随方案一并撤销**。P-1 未被净改动。

### 4.3 顺带记录：基线 FAIL 的正确归因方法

40 局首跑 52.5% FAIL 时，**先跑同批 seed 的旧行为对照**（`GD_SEED_TIER=3`）→ 55.0% 更差
→ 证明 FAIL 来自 40 局小样本（标准误 ±7.9%，撑不起 ±5 窗口），与改动无关。
**永远不要用"胜率变了"直接判定改动有害；先做同批 seed 的对照。**

---

## 5. 采集体系（现行架构）

### 5.1 分层

```
prod(7001)                           dev（离线分析）
┌─────────────────────────┐          ┌──────────────────────────────┐
│ style_capture.js（纯记录）│  JSONL  │ style_scan.mjs               │
│  · 建议牌 + 真人实出      │ ──────► │  · 每条样本 fork 一个干净子进程 │
│  · 四家手牌 + lastPlay    │  拉取   │  · 同局面同RNG起点跑各旋钮候选   │
│  · tier/engine/style      │         │  · 基线=空覆盖重算（同口径）     │
│  · 绝不调用任何决策函数    │         │  · Δ = 候选相对空覆盖的吻合率变化 │
└─────────────────────────┘          └──────────────────────────────┘
```

### 5.2 采集器契约（`platform/style_capture.js`）

- **opt-in**：`GD_CAPTURE_STYLE=1`；默认所有函数立即返回，零副作用、零文件写入。
- **绝不 import/调用** `decide`/`decideWithCfg`/`setRng`/`enumeratePlays`。
- 只写独立 JSONL（`GD_CAPTURE_FILE`），**绝不碰 `data/muse.db`**。
- 写入失败一律吞掉，不影响真人出牌。
- 输出字段：`captureId, at, roomId, seat, tier(=5 建议档), roomTier(=AI座位档), engine, style, knobs,
  replay{seed,level,step,seat,hands[4],lastPlay,lastPlaySeat}, suggestedAction/Cards,
  humanAction/Cards, match, humanCardsMatchedUI`。

**已验证零副作用**：开采集（且每步调用采集函数）与不开，5 局决策序列**完全一致**（PASS 0/5）。

### 5.3 离线扫描器（`tools/style_scan.mjs`）

**校准口径（容易搞错，务必遵守）**：
- 样本来自 **tier5 建议**、`roomTier=2` 的 AI 座位；旋钮在 tier2 才敏感。
- **基线 = tier2 空覆盖重算**（与候选同 RNG 起点、同 CFG）→ Δ 才有意义。
- **tier5 建议吻合率单独报告**，标注"口径不同，不参与 Δ"。
  （旧版曾拿 tier5 建议当基线去减 tier2 候选，Δ 全是假的——已修。）

**隔离方式**：**每条样本一个 fork 子进程**（子进程内跑空覆盖 + 全部候选，交错调用已验证无污染），
进程退出即销毁全部状态。子进程数 = 样本数（早期按"样本×候选"fork，慢 16 倍，已优化）。

候选网格（**只能来自 CFG 实测值，禁止凭直觉扩**）：
```
bombFloor: 0.10 / 0.45 / 0.65 / 0.80      (tier1/2/3/4)
blockAt:   0 / 3 / 4 / 5                  (tier2/3/4/5)
teamplay:  false / true                   (tier1 vs tier2+)
thrift:    0 / 0.2                        (tier1-4 vs tier5)
noise:     0.60 / 0.30 / 0.16 / 0.08 / 0  (tier1..5)
```

### 5.4 生产部署形态

```ini
# /etc/systemd/system/muse-games.service.d/capture.conf
[Service]
Environment=GD_CAPTURE_STYLE=1
Environment=GD_CAPTURE_FILE=/home/baiyefeng/style-capture.jsonl
```
- 7001 生产开采集；7002 测试实例不开。
- 关闭：删 drop-in → `daemon-reload` → `restart`（行为回到默认，无需改代码）。

### 5.5 打局采集 SOP

1. prod 7001 建房间，**AI 等级选 2**（`aiTier=2`）；
2. 真人坐席，正常打 **6–10 局**；
3. 用 `scp`（不要用 ssh 重定向，实测会拿到 0 字节）拉样本：
   `scp -O -o ProxyCommand=none -P 12403 -i ~/.ssh/id_ed25519 baiyefeng@149.30.242.156:/home/baiyefeng/style-capture.jsonl /tmp/sc.jsonl`
4. 跑 `node tools/style_scan.mjs --in /tmp/sc.jsonl --tier 2 --min 200`；
5. 样本 ≥200/旋钮/档位才允许给候选值。

### 5.6 首批线上样本实测（2026-12-06 22:25，20 条）

| 项 | 值 | 判读 |
|---|---|---|
| roomTier | 20/20 = 2 | 打局档位正确 |
| tier（建议档） | 20/20 = 5 | 符合设计 |
| engine | 20/20 = **v2** | v2 也透传 styleKnobs 到 core，口径可用；但敏感度与 v1 不同，分析时须按 engine 分组 |
| 四家手牌齐全 | 20/20 | 局面可完整重建 |
| 有 lastPlay | 15/20 | 其余为领出局面，正常 |
| tier5 建议 vs 真人 match | 25.0% (5/20) | 真人不总跟建议——正是校准需要的分歧信号 |
| tier2 空覆盖 vs 真人 | 30.0% (6/20) | 同口径基线 |
| 旋钮 Δ | `teamplay:false` **−15.0pt**，其余 0 | 证明旋钮已生效（修正接口 bug 后）；其余旋钮在这 20 样本中未触发 |

**样本量结论**：20 条只有 6 个命中基线，各旋钮多在 1–3 个决策上有影响，**远不足以定值**。
需继续打到 200+。

---

## 6. 踩坑清单（本系列新增，运维/复现必看）

| # | 坑 | 正解 |
|---|---|---|
| 1 | 把 tier4/5 传给候选种子 → 无限递归栈溢出 | 用 `seedCfgFor(tier)` 剥掉 `mcts` 字段 |
| 2 | 在线跑旋钮扫描污染真人局（4/5 局决策全变） | 采集纯记录，扫描移出进程（隔离子进程） |
| 3 | 拿 tier5 建议当基线减 tier2 候选，Δ 全假 | 基线也用 tier2 空覆盖重算；tier5 单列参考 |
| 4 | 40 局 baseline FAIL 误判为改动有害 | 先跑同批 seed 旧行为对照，看是否小样本波动 |
| 5 | 采集器把卡牌对象/字符串混记 → JSON 里变 `null` | 统一 `cardId(c)` 归一 |
| 6 | 在 ws.js 新增 `DEFAULT_ROOM_STYLE` 引用 → 平台自检 BAD | 记原始 `room.aiStyle`，归一化留给离线端 |
| 7 | 提交时间戳写成"未来时间" | 用已发生的真实时间；且**先提交再重启**，保证进程晚于提交 |
| 8 | `pgrep -f` 抓到 7002 旧进程误判环境 | 按 PID 逐个读 `/proc/<pid>/environ` 核对 PORT |
| 9 | **扫描脚本用 `decideWithCfg(cfg, knobs)` → 所有旋钮 Δ 全为 0** | `decideWithCfg` 收的是已算好的 cfg，**会丢弃 styleKnobs**；校准必须调 `decide(g, seat, tier, knobs)`（内部 `effectiveCfg` 才应用覆盖）。自检：任一旋钮应产生非零 Δ，全 0 即接口用错 |
| 10 | `room.engine` 可能是 `v2`，但校准网格取自 v1 的 CFG | 采集已记 `engine` 字段；分析前先核对 engine 分布，v1/v2 不可混算 |

---

## 7. 未完成 / 下一步

1. **采集样本**：等你打 6–10 局 tier2 局。
2. **旋钮校准**：拿吻合率变化后，按 L1-4 第 1–3 步做单旋钮 A/B → 组装 1–3 个强证据旋钮 →
   改写 `check_style_axes` A 组 → 三风格两两差异率 → baseline 45.7%±5 → 确定性 12/12 →
   托管开关 E2E（`L13_STYLE_TIMEOUT=1` 真跑一局，断言界面牌==出牌牌）。
3. **待提交**：`tools/style_scan.mjs` 的科学版改进（dev 未提交，prod 仍是旧版；离线工具不影响线上）。

---

L1-TECH-ARCHIVE
