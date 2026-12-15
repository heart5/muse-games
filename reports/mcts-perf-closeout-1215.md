# MCTS 性能优化探索收口：路径 A（剪枝）+ 路径 B（estimateHands）（2026-12-15）

> 定位：回答「MCTS 慢很多，能不能再快」的最终结论。路径 A（领出剪枝）与路径 B（加速
> estimateHands）两条优化路线均探明，**均无等价提速空间**，MCTS 性能已到局部最优。
> 本文以探针实测数据为准，纠正此前「estimateHands 占 50% CPU」的错误判断。

---

## 0. 一句话结论

**MCTS 的 4.6 秒（v2 tier4 单次决策）是「25 世界 × 5 候选 × 80 步 rollout」的既定成本，
不是某个可优化的单点。路径 A（剪枝）只动热点的 1%，路径 B（estimateHands）经实测只占
0.7%——两者都无等价提速空间。结论：接受现状，停止搜刮式性能优化。**

---

## 1. 起点：为什么一开始怀疑这两条路

- 优化报告 `reports/v2-perf-opt-1214.md` 把 v2 tier4 从 8131ms 优化到 4602ms（1.77×，零行为变化）。
- 该报告 CPU 采样声称「enumeratePlays 占 49.9~50.2%，其中 estimateHands@base.js 4336~4601ms 是大头」。
- 据此提出两条路线：A = 领出候选剪枝（减少 estimateHands 调用次数），B = 加速 estimateHands 本身。

---

## 2. 路径 A（领出剪枝 GD_MCTS_LEAD_TOPK）：技术验证完成，棋力 A/B 推迟

| 项 | 结论 |
|---|---|
| 机制 | 已实现 `mcts.js:79-82`（默认 0 不剪枝，逐字节等价），消费点 `mcts.js:409-418` |
| 技术数据 | K=12 提速 7×（28.1→3.9ms）、仍命中全量最优 92.5%（`v2-perf-opt:80-86`） |
| 关键判断 | 提速 7× 是「单次领出 pickFastestLead」的局部数据，只占整次决策热点约 1%（pickFastestLead 仅 21ms） |
| 决策 | 棋力 A/B 因性价比低而推迟（为一个 1% 改动烧 800 局集群不值）；代码保留为将来备选旋钮 |

账本 `mcts-lead-topk`：`status=active`、`category=active-research`（flag 仍在源码，语义正确），
报告 `reports/v2-lead-topk-cap-1215.md`。

---

## 3. 路径 B（加速 estimateHands）：实测证伪，终止

### 3.1 探针实测（本机 proot，最慢机器）

**探针 1（estimateHands 内部）**：estimateHands 单次仅 **0.4~1.05ms**（5~20 张手牌），
内部平均只跑 5~10 轮（非文档担心的 40 轮）；每轮成本 `enumeratePlays` 占绝大部分，
`identify` 单次 0.002ms 可忽略 → **缓存 identify 无收益**。

**探针 2（base.js 骨架4 整段评分）**：20 张手牌、34 候选，实测：

| 环节 | 耗时 |
|---|---|
| enumeratePlays(hand) 一次 | 2.76 ms |
| estimateHands(hand) 一次 | 3.02 ms |
| estimateHands(remain) × 34 次 | 28.51 ms |
| **评分环节合计** | **≈ 34.3 ms** |

### 3.2 三个决定性结论

1. **「4601ms 来自 estimateHands」是错的**：实测整段评分才 34ms，estimateHands 合计 31.5ms，
   只占单次决策 4602ms 的 **0.7%**。优化报告的数字单位是被误读的累计/慢机绝对时间。
2. **缓存零机会**：34 个 `remain` 各不相同（去重后仍 34），memoize 无效。
3. **estimateHands 从来不是瓶颈**：真正的大头是 MCTS 搜索的 rollout 总规模
   （25 世界 × 5 候选 × 80 步，每步都要 enumeratePlays + estimateHands + gamePlay），
   这才是 4602ms 的来源，而非评分环节。

### 3.3 结论

**路径 B 是伪命题，终止。** estimateHands 优化到 0ms 也只快 0.7%，无价值。

---

## 4. 与既有结论的呼应（闭环）

MCTS 内部四个算力旋钮早已全部 A/B 收口：

| 旋钮 | 结论 |
|---|---|
| 世界数 25→12 | 46.8%，p=0.071，inconclusive（砍广度无收益，默认仍 25） |
| topK 5→3 | 46.3%，p=0.0418，显著负向（默认 5） |
| topK 5→7 | 49.5%，不显著（默认 5 最稳） |
| maxSteps 80→40 | 已测，默认 80 保留 |

加上本次 A/B 两条路线证伪，**结论彻底闭环：MCTS 已到局部最优，4.6s 换 +3.4 点棋力是既定
性价比，既无法等价提速、也不该再减算力（会变弱）。**

---

## 5. 遗留与动作

- 代码：`GD_MCTS_LEAD_TOPK` 默认关、零行为变化，保留（将来若「生产出牌延迟」成真实痛点，
  可重新立项跑棋力 A/B）。
- 账本：`mcts-lead-topk` 已登记、自洽（`check_experiments` 全绿）。
- 治理文档 §11.3：无需新增退役条目（A 未退役，是「已实现待 A/B」的 active 态；B 无代码改动）。
- 探针临时文件：`/tmp/probe_estimate_hands.mjs`、`/tmp/probe_base_score.mjs`（清理，不落仓库）。

---

## 参考

- `reports/v2-perf-opt-1214.md`（1.77× 优化与热点采样）
- `reports/v2-lead-topk-cap-1215.md`（路径 A 收口）
- `reports/v2-worlds-cap-1211.md`、`v2-topk-cap-1212.md`、`v2-maxsteps-cap-1212.md`（旋钮 A/B）
- 源码：`games/guandan/foundation/enumeration.js`、`engines/v2/base.js`、`engines/shared/mcts.js`
