# 任务：启动 B 线 —— 从自博弈数据学习「对手手牌预测」，突破 v2 天花板

## 项目位置
- 代码：/root/workspace/life/muse-games
- 引擎：games/guandan/engines/v2.js + engines/v2/（situ/trib/compo/role）
- 数据：data/selfplay_t3.jsonl（1,132,073 条）、data/selfplay_t5.jsonl（113,386 条）
- 信念基线：games/guandan/belief.js（粒子滤波）、tools/belief_bench.mjs（评测口径）
- 训练脚手架：tools/train_value.mjs、tools/vnet/train_value2.mjs、tools/vnet/replay_features.mjs
- 多机：tools/cluster.mjs + worker.mjs + arena_core.mjs（本机 + Pixel6Pro 在线）
- 规划文档：docs/guandan-v2-next-plan.md（三路线）、docs/guandan-engine-versions.md（§1~§24）

## 背景（先读笔记取上下文，不要找回旧会话）
- Joplin《[MateX2] 掼蛋 AI 后续优化规划》= docs/guandan-v2-next-plan.md 的同步版
- Joplin《[MateX2] 掼蛋 AI 引擎版本总览》= docs/guandan-engine-versions.md 的同步版（§23/§24 最新）

## 为什么启动 B 线（核心动机）
v2 知识驱动引擎（无 MCTS）已证实：人类技巧硬编码不可移植。§23 + §24 干净消融结论：
COMPO（组牌心法）稳定 -8~-9 点、ROLE 中性、纯 tier2 底座（52.9%）才是 v2 最强形态。
要突破，唯一被学术证实稳定 +0.4 级/局的是 **对手手牌预测辅助任务**（guandan-rl 论文）。

## 本次任务（分四步，先小后大，每步都先验证再进下一步）

### 步骤 1：特征/标签工程（不写任何规则，先摸数据）
从 selfplay_t3.jsonl 提取「局面特征 → 对手剩余手牌分布」训练样本：
- **输入特征**（局面可见信息）：我的手牌 hand、已出牌 played、对手剩余张数 opponents、
  当前轮 lastPlaySeat/prevPlay、step、level。
- **标签**（对手真实手牌）：对手剩余手牌 = 全集（两副牌 108 张）− 我的手牌 − 已出牌，
  再按三家剩余张数划分。注意：单条记录只有决策者自己的 hand 和全局 played，
  **对手三家各自手里具体是什么牌，需要从「同 gameId 的完整轨迹」重建**——
  或用对手后续出牌反推（离线可回填）。先确认 selfplay_t3.jsonl 是否有足够信息
  重建对手手牌（可能需要在记录器里补对手 hand 字段，见步骤 4 前置）。
- **标签零噪声优势**：对手手牌是客观事实，不存在 v1 pairwise 的「标签方差」坑。

### 步骤 2：小模型离线验证（对标信念基线）
- 训练轻量分类器/逻辑回归：预测「对手某家能否压住某牌型」或「对手是否含某点数」。
- **评测口径必须复用 belief_bench.mjs 的规矩**：真值 = 对手真实手牌 + canBeat，
  基线 = 多数类/随机，绝不用模型自己的估计当真值。
- **对标线**：手工信念残局采样命中率 27.2% vs 随机 13.7%（约 2 倍）。
  学习模型要显著超过这个才值得继续；离线 AUC 与实战会脱钩（附录 A 教训），
  所以这里只看「预测命中率 vs 信念基线」，不看 AUC。

### 步骤 3：多机扩量（只有步骤 2 显著有效才做）
- 用 tools/cluster.mjs（本机 + Pixel6Pro）重跑/增采自博弈数据，或并行提取特征。
- 六机吞吐已实测（docs/guandan-engine-versions.md §19）：本机最快，Pixel6Pro 次之，
  TC/云 HCX/Termux/P50Pro 已排除。扩量前先 node tools/cluster.mjs --probe 确认节点。

### 步骤 4：接入决策（严格按铁律，最后才做）
- 只有学习模型离线命中率显著超信念基线，才考虑接入 v2。
- 接入前：先跑 200 局空对照（配对设计）确认工具无偏，再 ≥400 局消融。
- 接入方式候选：作为 v2 的第五个知识层（engines/v2/ 下新文件），
  或替换/增强现有 belief.js 的残局采样（但 belief 是 v1 共用，改动需声明）。

## 铁律（每条都是踩过的坑，不变）
1. v2 完全避开 MCTS，不改 ai_mcts.js；ai.js 是共用底座，改前必须声明。
2. 样本量 ≥400 局；120 局波动 ±10，240 局 ±5。
3. 隔离单变量用同档碰撞（tools/ab_collide.mjs），不用跨档对战。
4. 没有行为数据不写规则。
5. 端到端测试只打隔离实例（muse-games-test :7002 或本机临时端口+独立 DB），
   绝不碰生产域名 muse.xilong9.com。
6. 重启生产前查 `select count(*) from matches where ended_at is null`。
7. 碰撞/消融实验先跑空对照确认 ~50%（配对设计，同 seed 正反两局）。
8. 【B 线新增】离线「预测命中率 vs 信念基线」是唯一早期判据，不看 AUC；
   真值永远用对手真实手牌算，不用模型自己的估计当真值。

## 已知前车之鉴（务必先读，避免重蹈覆辙）
- v1 判负①「value net 替换 rollout」：根因是「局面绝对分 ≠ 动作排序」。
  → B 线不碰 rollout 替换，做的是手牌预测（分布/排序任务，非绝对分）。
- v1 判负②「P1 pairwise AUC 52.5%」：根因是标签方差（其余三家打到底的噪声）。
  → B 线标签来自真实手牌，零噪声。
- 附录 A「离线 AUC 0.7755 实战暴跌 30 点」：离线与实战脱钩的教训。
  → 早期只看预测命中率 vs 信念基线，不进实战。
- 遗留死代码：engines/v2.js 的 `__setLayers`/`LAYERS` 是死代码（layerOn 不读它），
  tools/v2_ab_test.mjs 因此是坏的。B 线做 A/B 前必须先修这个（见下）。

## 前置清理（步骤 4 之前完成即可）
- 修死代码：要么让 layerOn 回读 LAYERS（恢复 __setLayers 语义），
  要么删掉 __setLayers 并修 v2_ab_test.mjs 改用 env。这是 §24 标记的遗留。

## 交付与落纸
每完成一个步骤，结论写回 docs/guandan-engine-versions.md（新 §25 起）+ md2note sync +
（云上若有代码改动）git commit。B 线是一个独立阶段，建议也按「先小后大」分多个会话。
