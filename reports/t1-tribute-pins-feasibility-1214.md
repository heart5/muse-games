# T1 可行性分析 · 进贡先验约束采样（2026-12-14，不写代码）

> 定位：回答 `reports/todo-structural-blindspots-1214.md` 里 T1 的三个前置问题，
> 给出**可行 / 不可行 / 该怎么改**的结论与实施草案。**本文不含任何代码改动。**
> 结论先行：**技术上可行，但价值中等、实施中等风险**——建议按开关式接入，先做小规模 A/B。

---

## 0. 结论摘要

| 问题 | 答案 |
|---|---|
| `tributeLog` 能否支撑硬约束？ | ✅ **能，且数据完整**（`game.js:167-169` 记录 `{type,from,to,card}`，含 card id） |
| 进贡完成后手牌是否已是最终态？ | ✅ **是**（`game.js:166-168` 直接 splice+push 改了 `game.hands`） |
| 约束逻辑该放哪一层？ | **共享 `mcts.js` 的采样层**，但必须是**可选注入**（不改默认行为） |
| 预期收益 | **中等**（信息量真实存在，但只在"第一轮领出"阶段影响最大） |
| 建议 | **开关式接入 + 小规模 A/B**；若 inconclusive 则按 §11.2 退役 |

---

## 1. 前置问题一：`tributeLog` 能否支撑硬约束？

### 代码事实（`games/guandan/game.js:160-176`）
```js
// 转移牌
game.hands[seat].splice(idx, 1);
game.hands[t.to].push(card);
game.tributeLog.push({ type: t.kind, from: t.from, to: t.to, card });
// 落历史：回放靠 from/to + 牌 id 才能还原这次换牌
game.history.push({
  seat: t.from, action: t.kind, cards: [card], from: t.from, to: t.to, seq: ...
});
```

### 结论：数据**完整且可用**
- `tributeLog` 每一项含 `type`（tribute/return）、`from`、`to`、`card`（**完整 card 对象，带 id**）。
- 同一条信息也在 `game.history` 里（`action: 'tribute' | 'return'`，带 `from/to`）。
- 因此可以精确重建：「哪张牌从哪个座位流到哪个座位」。

### 但有一个**语义细节必须分清**
进贡有**两个动作**，信息价值不同：

| 动作 | 谁给谁 | 信息价值 |
|---|---|---|
| **进贡 tribute** | 末游 → 头游（双下时 三游 → 二游） | **高**：进贡方是"被迫交最大牌"，因此**我已确知**头游手里多了这张 |
| **还贡 return** | 头游 → 末游（还一张 ≤10 的小牌） | **中**：也是确知转移，但还的是小牌，对方选择性有限（`tribute.js:56` 的合法池） |

**关键洞察（用户的直觉完全正确）**：
- 末游被迫交出**最大的牌**（红桃级牌除外）→ 从我的视角，**头游手里必然有那张具体的牌**；
- 末游**失去了**那张大牌 → 其牌型结构必然更弱；
- 双下时信息量×2；抗贡成功（`game.js:117-128`）时**没有任何换牌**，也就没有先验可加。

---

## 2. 前置问题二：打完贡后 `game.hands` 是最终态吗？

### 代码事实
- `submitTribute` **直接修改 `game.hands`**（splice 出、push 入），不是延迟结算。
- `advanceTributeTask`（`tribute.js:92`）只推进任务指针，不再动牌。

### 结论：**是最终态**
这意味着两件事：
1. **`unknownPool` 计算本身是正确的**——它用 `game.hands` 的**当前张数**分配，所以张数约束天然满足。
2. **缺的只是"哪张牌在谁手里"的约束**，不是"几张"的约束。

> 这大大降低了实施难度：不需要重建手牌，只需要在采样时**把已确知的牌钉到确定座位**。

---

## 3. 前置问题三：约束逻辑该放哪一层？（治理定性）

这是最关键的问题，直接决定改动落在 P-1/P-2 还是 P-3。

### 候选方案对比

| 方案 | 放在哪 | 优点 | 缺点 | 判定 |
|---|---|---|---|---|
| **A. 共享 mcts.js 采样层** | `engines/shared/mcts.js` 的 `sampleWorld` | 一处改动，v1/v2 都受益；`sampleWorld` 已有 `opts` 参数（`:79`） | 改动共享设施，两引擎同时受影响 | ✅ **推荐**，但必须可选注入 |
| B. 各引擎自己注入 | `v1/decision.js` / `v2/base.js` 传 `opts.tributePins` | 谁的引擎谁负责 | 逻辑重复两份；v2 目前还没接 MCTS 的额外 opts 通路 | ⚠️ 备选 |
| C. 放进 foundation | `foundation/*` | 视为客观事实 | foundation 是 P-1 受保护，改动成本极高；而这更像"采样策略"而非"客观能力" | ❌ 不建议 |

### 定性判断：**这是"客观事实"还是"引擎偏好"？**

分析：
- 「头游手里有那张贡入的牌」是**规则决定的事实**，不是偏好 → 偏客观。
- 但「**要不要**把这个事实用作采样约束」是**策略选择**（也可以选择忽略，因为约束会让采样空间变窄）。
- **结论**：事实是客观的，**使用方式**是策略。所以：
  - 事实的**提取**（从 tributeLog 算出 pins）放在共享层是合理的；
  - **是否启用**必须由引擎/开关决定，默认关闭。

### 落地位置建议
```
engines/shared/mcts.js
  ├─ 新增 export function tributePins(game, seat)   // 纯函数，提取确定信息
  ├─ sampleWorld(..., opts) 增加：if (opts.tributePins) 先钉牌再随机分配剩余
  └─ 默认 opts.tributePins 为空 → 行为与现在逐字节一致
```
**关键：默认不启用时，`sampleWorld` 的输出必须与现在完全一致**（满足 §11.1(b) 默认零变化）。

---

## 4. 实施草案（开关式，待批准后执行）

### 4.1 开关定义（按 §11.1 四条登记）
| 项 | 值 |
|---|---|
| 开关全名 | `GD_MCTS_TRIBUTE_PINS` |
| 默认值 | `'0'`（关闭） |
| 归属模块 | `engines/shared/mcts.js`（`sampleWorld` 内**逐决策动态读取**） |
| 实验目的 | 验证"把进贡已确知牌面作为采样硬约束"能否提升棋力 |

### 4.2 算法草案
```
tributePins(game, seat):
  pins = []   // [{cardId, holder}]
  for each entry in game.tributeLog:
    if entry.type === 'tribute':  pins.push({cardId: entry.card.id, holder: entry.to})
    if entry.type === 'return':   pins.push({cardId: entry.card.id, holder: entry.to})
  // 只在"还活着"的座位上加约束；已走完的座位其牌已在 discard/出牌记录里
  过滤掉 holder 已走完（lastResult 名次）或该牌已打出（playedCardIds 含此 id）的条目
  return pins

sampleWorld(game, seat, rng, opts):
  if (!opts.tributePins) → 老逻辑（完全不变）
  否则：
    1. 未知池 = 全副 − 我的 − 已出
    2. 对每个 pin：若 holder !== 我 且 holder 未走完 → 从池中取出该牌，钉给 holder
    3. 剩余池按各座位「剩余张数 = 实际张数 − 已钉张数」随机分配
    4. 结果必须过 validateWorld（`:135`），失败则回退到老逻辑（安全阀）
```

### 4.3 三个必守的安全阀
1. **回落保底**：约束后张数对不上（例如 pin 的 holder 已经打出了那张牌但日志滞后）→ **退回均匀采样**，绝不崩。
2. **复用 `validateWorld`**：`mcts.js:135` 已有自洽校验（张数符、无重复、不碰我的手牌/已出牌），加入约束后必须仍过。
3. **只在 `tier≥4` 生效**（MCTS 才进入），tier 1–3 完全不受影响。

---

## 5. 预期收益评估（诚实版）

### 5.1 为什么值
- 进贡牌面是**免费的确知信息**（不是推断，是规则强制）。丢弃它在信息论上是浪费。
- 影响"头游可不可能压我"这个**关键判断**——头游手里多一张已知的大牌，其压制力被我低估了。

### 5.2 为什么可能只是"中等"收益
| 因素 | 影响 |
|---|---|
| **只影响前几轮** | 随着牌被打出，`playedCardIds` 增加，未知池缩小，随机性下降，先验价值递减 |
| **pin 数量有限** | 单下一对（2 张），双下两对（4 张），占未知池 81 张的 2.5%~5% |
| **`forkWorld` 的已出/历史仍随机** | 约束只改善"起始世界"的真实性，rollout 后续仍按 tier2 打 |
| **信念采样已部分覆盖** | `beliefWorld`（`:86-89`）若启用，粒子滤波可能已吸收部分信息 |

**粗估**：如果有效，可能是 **+1~3 点**量级（类似注入 MCTS 的 +3.4 点那种）。
但**也可能 inconclusive**——因为 A/B 的噪声带本身就有 ±3.5 点。

### 5.3 与既有结论的关系
- `v2-worlds-cap`（12 vs 25 世界）得 46.8%、CI 跨 50% → **inconclusive**。说明"世界采样质量"的
  改动在本项目里已经出现过一次"理论该有用、实测说不清"的情况。**必须对此有心理准备。**

---

## 6. A/B 设计（跑前锁定口径）

| 项 | 设定 |
|---|---|
| 口径 | 配对镜像 `mirror-seed`，**400 对（800 局）** |
| 引擎 | **v2 优先进**（v2 是实验引擎）；v1 单独立项（v1 是生产默认，风险更高） |
| 档位 | `tier 4`（MCTS 生效下限） |
| 对照 | 空对照：两组都设 `'0'` → 必须 ≈50% |
| 明确不设 | `GD_MCTS_TIME_BUDGET`、`GD_V2_WORLDS`（保持实验条件干净） |
| 跑前锁定门槛 | 正向 = 胜率 ≥53% 且 CI 下界 >50%；负向 = ≤47% 且 CI 上界 <50%；其余 inconclusive |
| 记账 | `docs/cluster-usage.jsonl` + 核对 JSON `games` 字段足额 |
| 产物 | 报告含 数字/CI/p 值/verdict + 确定性自检证据（铁律 11） |

---

## 7. 风险清单

| 风险 | 等级 | 缓解 |
|---|---|---|
| 改动共享 `mcts.js` 影响 v1 | **高** | 开关默认 `'0'`；空对照验证；先只给 v2 开 |
| 约束世界非法（张数/重复） | 中 | `validateWorld` 兜底 + 失败回退均匀采样 |
| 进贡日志与实际手牌不同步（历史局/挂起恢复） | 中 | pins 生成时**校验该牌确实不在已出集合**；不符则丢弃该 pin |
| 挂起恢复丢 tributeLog | ~~中~~ **已排除** | `serGame` 用 `...g` 展开，`tributeLog` 完整保留（`suspend.js:15-21`）；旧快照缺字段时自动降级为无约束 |
| inconclusive 后变成死开关 | 中 | 按 §11.2 限期三清理 |

### 7.1 【已查清】断线快照是否保存 `tributeLog`？

**答：保存。** `platform/suspend.js:15-21` 的 `serGame(g)` 是：
```js
function serGame(g) {
  if (!g) return null;
  return { ...g, responders: [...(g.responders || [])] };
}
```
它把整个 `game` 对象**展开深拷贝**，只额外处理了 `responders`（Set → Array）。
`tributeLog` 与 `tributeTask` 因此**原样保留**，`deserGame`（`:23-29`）恢复时同样 `...raw` 展开。

**结论**：
- ✅ 断线/封盘恢复后 `tributeLog` 仍在 → 约束采样依旧可用；
- ⚠️ **前提**：`snap.game` 要经过 JSON 序列化（`card` 对象内的字段必须可 JSON 化）。
  `card` 是纯数据对象（`{id, rank, suit, isJoker, isBig}`，见 `rules.js:21-36`），**可安全序列化**；
- 旧快照若缺 `tributeLog` → `tributePins` 返回空 → 自动降级为无约束（**安全降级，不会崩**）。

**这一项风险已排除，不再是阻塞项。**

---

## 8. 建议的执行顺序

| 步骤 | 内容 | 产出 |
|---|---|---|
| ~~S1~~ | ~~确认 `suspend.js` 快照是否含 `tributeLog`~~ **✅ 已完成：含** | 见 §7.1 |
| S2 | 写 `tributePins()` 纯函数 + 单测（不接采样） | 单测通过，零行为变化 |
| S3 | 接 `sampleWorld` 的 opts 通路，开关默认 `'0'` | 空对照 ≈50% 验证 |
| S4 | v2 tier4 400 对 A/B | 报告 + verdict |
| S5 | 正向 → 评估是否给 v1 开、是否改默认；负向/inconclusive → §11.2 退役 | 账本更新 |

**S2~S3 是零风险阶段**（默认关，行为逐字节不变），可以先做；S1 已完成。

---

## 9. 最终建议

> **值得做，但按"小步验证"走**：
> 1. ~~S1 查快照~~ **已完成：`tributeLog` 完整保留**；接着做 S2（纯函数 + 单测）——**零风险**；
> 2. S3 接入但默认关——**零行为变化**；
> 3. S4 用 400 对说话——**跑前锁定门槛，别事后找理由**；
> 4. 无论结果如何都落纸 + 走 §11.2 生命周期。

**不建议**做的：
- ❌ 直接改默认真实行为（风险不对等）；
- ❌ 只改 v1（v1 是生产默认，应先在最安全的 v2 验证）；
- ❌ 跳过可行性直接进 A/B（现已排除快照丢数据风险，但仍需 S2 单测保证不生成非法世界）。

---

## 参考
- `games/guandan/game.js:95-176`（进贡流程与 submitTribute）
- `games/guandan/engines/shared/mcts.js:64-115`（unknownPool / sampleWorld / validateWorld）
- `games/guandan/tribute.js:56-92`（还贡规则与任务推进）
- `platform/suspend.js:49,87`（断线快照，待补查）
- `reports/todo-structural-blindspots-1214.md`（待办原始记录）
