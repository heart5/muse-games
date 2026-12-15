# GD_MCTS_LEAD_TOPK 领出候选剪枝 · 技术验证与棋力 A/B 推迟（2026-12-15）

> 定位：记录 A 路径（领出候选剪枝）的现状收口——机制已实现、技术验证完成，
> 棋力 A/B 因性价比低而推迟，不烧集群算力。本文只陈述事实，不含未决结论。

---

## 1. 结论（一句话）

**剪枝机制已实现且技术事实齐全（K=12 提速 7×、仍命中全量最优 92.5%），但棋力 A/B 暂不跑**：
剪枝只作用于「单次领出 `pickFastestLead`」这一小段（28.1→3.9ms），占整次决策热点的
约 1%；而 v2 tier4 整次决策的 50% CPU 在 `base.js` 评分环节的 `estimateHands`，与剪枝无关。
为一个「最多快几个百分点」的改动烧 800 局集群算力，性价比过低。

---

## 2. 事实链（均有 file:line 依据）

| 事实 | 依据 |
|---|---|
| 剪枝开关已实现 | `games/guandan/engines/shared/mcts.js:79-82`（`resolveLeadTopK`，默认 0 = 不剪枝，逐字节等价） |
| 剪枝消费点 | `mcts.js:409-418`（领出时只对张数最多前 K 个算 `estimateHands`） |
| K=12 提速 7× | `reports/v2-perf-opt-1214.md:80-86`（28.1→3.9ms，仍命中全量最优 92.5%） |
| 剪枝只占热点 1% | `v2-perf-opt-1214.md:24`：`pickFastestLead` 仅 21ms，占总额可忽略 |
| 真正瓶颈在别处 | `v2-perf-opt-1214.md:26-30`：`estimateHands@base.js` 4336~4601ms 是 50% CPU 根因 |
| 优化后仍剩 4602ms | `v2-perf-opt-1214.md:12`，剩余大头是「与候选相关的 handsLeft」，非剪枝能解 |

---

## 3. 为什么棋力 A/B 推迟（决策依据）

1. **剪枝只动了热点的 1%**：提速 7× 是「单次领出」局部数据，对「整次决策 4602ms」贡献
   预计仅个位数百分点。
2. **真正矛盾在路径 B**：`estimateHands` 占 50% CPU（`enumeration.js:143-165`），是 L0 受保护
   模块，才是「治本」所在。
3. **战略判断**：治理文档与 `next-session-plan-1214.md` 均已定调「MCTS 已挖到局部最优，
   停止搜刮式小步优化」。为一个局部 1% 改动跑集群 A/B，不符合此判断。
4. **代码零回退**：剪枝代码默认关闭、零行为变化，保留为「将来真要提速时」的备选旋钮，
   无需删除。

---

## 4. 当前状态

- 账本 `mcts-lead-topk`：`status=active`、`category=active-research`（flag 仍在源码，语义正确，
  非缺陷——与 `v2-topk-cap` 等「已实现、待 A/B」条目同款）。
- 代码：`GD_MCTS_LEAD_TOPK` 默认 0，生产行为逐字节不变。
- 下一步：路径 B（加速 `estimateHands`，P-1 受保护模块），先做零风险性能探针探路。

---

## 5. 若将来要启用（重新立项条件）

K=12 剪枝若某天因「生产出牌延迟」成为真实痛点，可重新立项跑棋力 A/B：
`node tools/ab_collide.mjs --flag GD_MCTS_LEAD_TOPK --on 12 --engine v2 --games 400 --tier 4`
（需集群，本机 v2 tier4 单决策 4.6s 不现实）。届时按 §11.1 重新确认 purpose 并预注册门槛。
