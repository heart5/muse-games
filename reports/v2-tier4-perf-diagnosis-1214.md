# v2 tier4 性能诊断（2026-12-14，只诊断未改动）

> 定位：查清「v2 tier4 单次决策 6.5~10.8 秒」的原因，为 T1-S4 的 A/B 能否跑动提供依据。
> **本轮不改任何代码**（热点文件是 P-1 受保护）。结论先行：瓶颈是 `pickFastestLead`
> 对每个候选重复算 `estimateHands`，不是文档猜测的「estimateHands 本身慢」。

---

## 1. 现象

| 配置 | 单次决策耗时 |
|---|---|
| v1 tier4 | **675 ms** |
| v2 tier3（无 MCTS） | 38 ms |
| **v2 tier4** | **6475~10801 ms（10~16× v1）** |

文档 `guanlan-08-mcts.md` §9 记录的历史代价是「约 4.7×」，实测已达 10× 以上。

**与 T1 改动无关**：`GD_MCTS_TRIBUTE_PINS=0` 时 6636ms、`=1` 时 6304ms，两者同量级。

## 2. CPU Profiler 实测（node --cpu-prof，单次 v2 tier4 决策）

| 占比 | 函数 | 文件 |
|---|---|---|
| **50.9%** | `enumeratePlays` | `foundation/enumeration.js` |
| 11.4% | `estimateHands` | `foundation/enumeration.js` |
| 7.5% | `groupByRank` | `rules.js` |
| 7.3% | GC | — |
| 5.7% | `identify` | `identify.js` |

**推翻原猜想**：文档说「优化方向：缓存 estimateHands」，但它只占 11.4%；
真正的大头是 `enumeratePlays`，占一半以上。

## 3. 根因链条

```
mcts.js:511  pickFastestLead(g, seat)
  └─ enumeratePlays(hand)                    → 27 张手牌约 3 ms、产出 50 个候选
     └─ for (const o of leadOpts)            → 对 50 个候选各算一次
        └─ estimateHands(rest)               → 单次内部循环 13 轮
           └─ 每轮都调 enumeratePlays       → 13 次
```

单次 `pickFastestLead` 全遍历实测 **45 ms**。
而一次 v2 tier4 决策 = 25 世界 × 5 候选 ×（rollout 最多 40 步，每步领出都走 `pickFastestLead`）
⇒ 组合放大到秒级。

## 4. 为什么「缓存 estimateHands」收益有限

`estimateHands` 内部链路的手牌状态**每轮都不同**（13 轮 = 13 个不同子集），
缓存命中率低。真正的浪费在于**同一次决策内，对 50 个候选各算一遍 `estimateHands`**，
以及**跨世界重复计算相同局面**。

## 5. 可行的优化方向（按性价比排序，均未实施）

| 方案 | 做法 | 预期 | 风险 |
|---|---|---|---|
| **A. 候选剪枝** | `pickFastestLead` 不必遍历全部 50 个候选；按张数降序取前 K（如 12）即可覆盖绝大多数最优解 | **最大**，直接砍掉 ~75% 调用 | 改变 rollout 行为 → 需 A/B |
| **B. 世界级记忆化** | 同一决策内，相同 `(手牌指纹, level, prevInfo)` 复用 `enumeratePlays` 结果（Map 缓存，决策结束即丢弃） | 中；跨世界同局面的重复可省 | 低（纯函数缓存，不改行为） |
| **C. 降低 rollout 规模** | `mctsWorlds` 25→12（生产已在用 `GD_V2_WORLDS=12` 止血） | 快约 2× | 已测 inconclusive |
| **D. estimateHands 快路径** | 短手牌时跳过完整枚举，用张数近似（文档已用于 `pickFastestLead` 的注释说明） | 中 | 精度损失，需 A/B |

## 6. 治理约束（关键）

`foundation/enumeration.js` 在 `L0_CONTRACT.json` 内，属 **P-1 受保护**。任何改动需：
1. 事前声明 → 2. 备份 → 3. ≥400 局同口径 A/B → 4. 双端门禁 → 5. 更新契约哈希。

而方案 A/C/D 都会**改变决策行为**，必须走完整 A/B；方案 B 是纯缓存（不改行为），
但仍属 P-1 改动，需逐字等价验证 + 契约哈希更新。

## 7. 对 T1-S4 的影响

- v2 tier4 单局约 10 分钟 ⇒ 80 对（160 局）= 约 26 小时（单进程）。
- 即使 7 节点集群并行，每节点仍要跑十几局慢局，整体仍需数小时。
- **结论：不先解决性能，T1-S4 的 v2 部分不具可执行性。**
- 可选：先只跑 **v1**（675ms/决策，80 对约 3 小时，可接受），v2 待性能优化后再补。

## 8. 本轮未做任何改动

本报告仅为诊断。下一步需用户决定是否投入性能优化（涉及 P-1 保护流程）。
