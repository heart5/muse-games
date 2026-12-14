# v2 tier4 性能优化（2026-12-14）：1.77× 提速，零行为变化

> 定位：记录本次性能优化的**根因、过程、验证**，并纠正诊断报告里两个错误猜测。
> 上游：`reports/v2-tier4-perf-diagnosis-1214.md`（诊断）、`reports/t1-s3-sampling-integration-1214.md`。

---

## 1. 结果

| 指标 | 改前 | 改后 | 变化 |
|---|---|---|---|
| v2 tier4 单次决策 | **8131 ms** | **4602 ms**（3 次中位） | **1.77× 提速** |
| 行为 | — | — | **逐字节一致（零变化）** |
| 测试 | 155 | 155 | 全绿 |
| 确定性 | 12/12 | 12/12 | 一致 |
| 契约 | 14/14 | 14/14 | 不变 |

## 2. 真正的根因（诊断报告里的猜测是错的）

### 猜测一：`pickFastestLead` 遍历 50 个候选 → **不是它**
实测 `pickFastestLead` 只占 21ms，因为该函数**根本不调 `estimateHands`**（只是挑张数最多的）。

### 猜测二：缓存 `estimateHands` → **方向对但位置错**
CPU 采样显示 `enumeratePlays` 占总额 **49.9~50.2%**，而调用链追出来是：

```
estimateHands@enumeration.js <- (anon)@base.js    4336~4601 ms   ← 大头
estimateHands@enumeration.js <- decideWithCfg      485 ms
estimateHands@enumeration.js <- payoff@mcts.js       29 ms
pickFastestLead@mcts.js                              21 ms       ← 几乎可忽略
```

**真凶**：`games/guandan/engines/v2/base.js` 的评分环节里，一行**与候选无关的不变量**
被写在了 `map()` 回调内部：

```js
const scored = plays.map((p) => {
  const handsLeft = estimateHands(remain, level);
  const before = estimateHands(hand, level);   // ← 只依赖 hand/level，却每个候选重算一次
  const handsSaved = before - handsLeft;
```

50 个候选 → 同一件事算 50 遍 → 每遍内部再循环 13 轮 `enumeratePlays`。

## 3. 修法

把不变量提到循环外：

```js
const before = estimateHands(hand, level);   // 循环外，只算一次
const scored = plays.map((p) => {
  const handsLeft = estimateHands(remain, level);
  const handsSaved = before - handsLeft;
```

**数学结果完全不变**（`before` 与 `p` 无关），只是不再重复劳动。

## 4. 验证：为什么敢说是「零行为变化」

用 `git worktree` 取改动前版本，跑 **v2 tier3** 完整对局（2 局 × 60 步），
序列化全部 `history` 后逐字节比对：

```
cmp /tmp/v2-before.json /tmp/v2-after.json
→ ✅ 完全一致
```

加上：
- `npm test` 155/155；
- `check_determinism.mjs` 12/12 组逐字节一致；
- 契约 14/14、模块 16/16、账本 37 条自洽。

## 5. 失败的尝试（留档）

**先做了「候选剪枝」（`GD_MCTS_LEAD_TOPK`），但只快了 6%**（8131→7659ms）。
教训：**没追调用栈就动手优化 = 猜**。

剪枝数据本身有价值，保留在代码里（默认关闭）：

| K | 提速 | 仍命中全量最优 |
|---|---|---|
| 5 | 21× | 67.5% |
| 8 | 12× | 87.5% |
| **12** | **7×** | **92.5%** |
| 16 | 4.3× | 95.0% |
| 49（全量） | 1× | 100% |

> 剪枝会改变 rollout 行为（牺牲 5~32% 的最优命中率），默认关闭；
> 若将来要启用，需独立 A/B。本次真正生效的是"不变量提升"，它零风险。

## 6. 改动清单

| 文件 | 改动 | 性质 |
|---|---|---|
| `games/guandan/engines/v2/base.js` | `before` 提到循环外（+5/−1） | **纯性能，零行为变化** |
| `games/guandan/engines/shared/mcts.js` | 新增 `resolveLeadTopK()` + 可选剪枝（+29） | 默认关闭，不改变默认行为 |

> 两者均不在 `L0_CONTRACT.json` 内（引擎层 P-3），无需更新契约哈希。

## 7. 剩余优化空间

改后仍有 4602ms，`estimateHands@base.js` 里 `handsLeft` 每候选一算（占剩余大头）。
它是**与候选相关**的量（`remain` 各不相同，实测 50 个候选 50 个不同 remain，无重复可省），
只能靠减少候选数（剪枝，需 A/B）或加速 `estimateHands` 本身（P-1 文件，需走保护流程）。

## 8. 对 T1-S4 的影响

- v2 单局从约 10 分钟降到约 5~6 分钟；80 对（160 局）单进程仍需数小时，但已可用集群分摊。
- 建议：性能已可接受，S4 可推进；若要更快，再评估启用剪枝 + A/B。
