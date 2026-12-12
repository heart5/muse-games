# GD_V2_TOPK_UP 候选数 5→7 A/B（B 补缺，待跑）

## 背景
- ABCD 路线图 B 阶段原定 topK 测 3/5/7 三档（会话 seq 16371），实际 B-2 只做了 5→3（46.3% 负向，保持 5），**7 档从未测**。
- topK=3 负向**不逻辑推出** 7 的走向：3 是缩窄候选面（丢了第 4/5 名候选，变弱）；7 是扩大候选面（多纳入第 6/7 名候选），可能变强也可能因引入噪声候选变弱，必须实测。
- 2026-12-13 B 阶段核查确认此缺口，用户授权"先做补跑，再清尾，搞完再议 C"。

## 方案（收益 / 代价）
- 新增 v2 专属独立 env `GD_V2_TOPK_UP`（默认未设 → **不写 `opts.topK`**，走共享默认 5，逐字节等价）。
  改动点仅 `engines/v2/base.js` 的 `decideWithMCTS`：
  ```
  const topKUpOverride = Number(process.env.GD_V2_TOPK_UP);
  if (Number.isInteger(topKUpOverride) && topKUpOverride > 0) opts.topK = topKUpOverride;
  ```
- 为何不用现有 `GD_V2_TOPK`：账本 flag 全局唯一（`tools/check_experiments.mjs:87`），`GD_V2_TOPK` 已被 B-2 占用，复用会篡改历史实验语义，故新开独立 flag。
- 收益：多 2 个候选可能捞回被 5 档漏掉的好牌型；代价：候选面变宽 → 每手多约 40% rollout 算力，且第 6/7 名候选质量低可能稀释 MCTS 选择。
- 一次一个旋钮：本次只测 topK=7，不改 maxSteps / worlds 等。

## 验证（默认零变化）
- 未设 env 时 `opts.topK` 缺席 → `?? 5`，与改前逐字节一致。
- 确定性门禁改前后逐字节一致（12/12）；语法 OK、账本 33 条自洽。
- 默认路径指纹：本次注入前后均为 `FP_SHA 62893b35…`（git stash 对比，完全一致 → 零漂移）。
  注意基线 `f1b501c4…`（B-2/B-3 记录）是 A 方案前（共享默认 maxSteps=80）的指纹；
  A 方案把默认改成 40 后新基线变为 `62893b35…`，与本次注入无关。

## A/B 设计
- 账本条目 `v2-topk-up`：flag=`GD_V2_TOPK_UP`，on=`7`，off=`0`（默认 5），
  engine=v2，tier4，mirror-seed，minPairs=80，probe=true，control=false。
- 门禁：重生成 `dsh.cluster.json` → 本地小样本归属自检（`SELFCHECK ✅`，count=3）→
  集群 `--task experiment --spec v2-topk-up --engine v2 --games 400 --tier 4 --no-selfcheck --shard-timeout 7200000`。
- 目标 400 对（800 局）；若节点掉线缺额 ≤2% 且 err=0，按实际局数判定。

## 风险
- 候选变多 → 每手算力涨约 40%（v2 强档本就慢，生产有 2s 墙钟预算兜底，离线实验不设预算以保证可复现）。
- 新增 env 注入点扩宽引擎→能力接口面，但默认值逐字节等价，跑前跑后确定性门禁比对。
- 中途读数全是噪声（B-2 教训：43.8%→48.1%→46.3%），必须跑满预注册样本才判定。

## 判定标准（跑前锁定）
- 胜率 ≥ 53% 且 95% CI 下界 > 50% → 正向，可作为 v2 新默认（5→7，代价是算力涨）。
- 胜率 ≤ 47% 且 95% CI 上界 < 50% → 负向，保持 5，结论落纸归档。
- 其余（区间跨 50%）→ inconclusive，不改默认。

## A/B 结果

（待跑满预注册 400 对后填入；中途读数一律视为噪声，不下结论——B-2 教训。）

## 过程说明

（待补）
