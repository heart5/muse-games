# 掼蛋 AI 工程 · 08 MCTS 讲透（信息集蒙特卡洛搜索）

> 定位：把 `games/guandan/engines/shared/mcts.js`（684 行）彻底讲明白——它是什么、为什么这样设计、
> 一次决策怎么走、收益怎么算、踩过哪些坑、两个引擎怎么共用。源码引用带 `文件:行号`。
> 最后更新：2026-12-11（两引擎解耦 + v2 默认接入后重写；对应 HEAD `d7ed1e2`，生产已上线）。

---

## 0. 一句话总纲

> **这不是传统棋类那种「把对手当最优、往深了搜索」的树搜索，而是「信息集蒙特卡洛」——
> 随机采样若干种「对手手牌的可能真相」，在每种真相里快速打一局到结束，统计每个候选动作的
> 平均收益，选平均分最高的。**

它要解的核心难题是掼蛋的**不完全信息**：你看不见另外三家的牌。如果假装知道对手牌、替他算
最优应对，会「越搜越错」。`mcts.js:1-14` 的开头注释把这个设计哲学写死了。

---

## 1. 它在引擎里的位置：共享积木，两个大脑

两个引擎**共用同一个 MCTS 积木**（`engines/shared/mcts.js`，零 v1 依赖），但各自注入自己的策略。
> 注：2026-12-15 上线的 v3 潜渊（guandan-rl 学习型）**不走 MCTS**（神经网络直出单步决策，经 HTTP 调
> HCX 常驻服务），故不在本手册覆盖范围内；本手册的「两个引擎」指 v1/v2。

```mermaid
flowchart LR
  V1["v1 磐石 · engines/v1/decision.js"] -->|"policy: decide/decideWithCfg"| MCTS
  V2["v2 谋定 · engines/v2/base.js"] -->|"policy: decide/decideWithCfg"| MCTS
  MCTS["shared/mcts.js · decideMCTS"] --> R["采样世界 → rollout → 平均收益"]
  R --> A["选最高分动作"]
```

- 只在 **tier 4/5**（高手/大师档）启用。`decision_base.js:28-29`：
  `4: {mcts:true, mctsWorlds:25, mctsBudget:80}`、`5: {... belief:true}`。
  tier 1-3 是纯启发式，不进 MCTS。
- v1 注入自己的 `decide/decideWithCfg`（`v1/decision.js:175-179`）；
  v2 注入 `v2/base.js:182` 的自有策略。**同一套搜索，两个大脑**——这正是「引擎独立发展」的落点。
- v2 的接入口：`v2.js:83-86` 的 `coreDecide`，tier≥4 → `ownBaseMCTS({...CFG[tier], mcts:true})`；
  `v2/base.js:172-185` 的 `decideWithMCTS` 组装 opts 并调用共享 `decideMCTS`。

---

## 2. 一次决策的完整流程

顶层入口 `decideMCTS(game, seat, opts)`（`mcts.js:548`），五步：

```mermaid
flowchart TD
  S1["① 硬规则先行<br/>一手走完直接出 / 让队友 / 对手≤3张必压"] --> S2
  S2["② 候选来源<br/>本档启发式首选 + 张数最多的补漏，凑 3~5 个"] --> S3
  S3["③ 采样 N 个世界<br/>未知牌随机分给对手，按其剩余张数"] --> S4
  S4["④ 每世界×每候选 rollout<br/>我先出这手→快速打到结束→记收益"] --> S5
  S5["⑤ 按平均收益排序<br/>跟牌时把'过'也当候选一起评估"]
```

**关键反直觉点**：MCTS 在这里**不做「从零选动作」**，而是「**验证启发式推荐**」。
`mcts.js:579-582` 写得很直白——先用本档启发式拿到首选（覆盖全、经验老到），再补几个
"张数最多"的防漏大牌型，MCTS 只在这 3~5 个候选里做平均收益验证。这是「有限候选 + 平均验证」，
不是「全树展开」。

---

## 3. 第一步：世界采样

| 环节 | 实现 | 位置 |
|---|---|---|
| 未知牌池 | 全副 108 张 − 我的手牌 − 已出牌 | `mcts.js:86` |
| 采样一个世界 | 未知池随机分给另外 3 家，每家按当前剩余张数发牌 | `mcts.js:96` |
| 进贡牌 | 仍在未知池——因为我不知道对手哪张是贡来的（正确） | `mcts.js:82-84` |
| 可复现 | `makeRng(seed)`，默认固定种子 `20261130` | `mcts.js:171` |

有 value_model 时 tier5 走信念采样（`belief:true`），无模型时纯随机。`mcts.js:135` 的
`validateWorld` 是单测用的自洽校验（每家张数对、无重复、不与我的牌/已出牌重叠）。

---

## 4. 第二步：rollout 与收益函数（核心）

### 4.1 模拟策略 `greedyMove`（`mcts.js:280`）

目标不是最强，而是「像正常人且极快」。默认 `ROLLOUT_POLICY='tier2'`（`mcts.js:261`）：
tier3 单步约 30ms 跑不动 50 世界×80 步，greedy 又太弱模拟出来不像人，tier2 单步约 0.35ms
且带 teamplay/bombGuard，是「够强又够快」的折中。领出时用 `pickFastestLead`（`mcts.js:266`）
挑甩牌最多的一手，让顺子/连对/钢板参与竞争。

### 4.2 收益函数 `payoff`（`mcts.js:421`）——修过两个经典 bug

| 局面 | 收益信号 | 量纲 |
|---|---|---|
| 终局·我方一游 | 直接判赢 | +100 |
| 终局·我方名次优于对手 | 名次越靠前分越高 | +60 ~ +55 |
| 终局·我方劣于对手 | 名次越靠后分越低 | −60 ~ −55 |
| 终局·对方先走完 | 判负 | −100 |
| 未分胜负 | (对方手数 − 我方最快手数) × 0.25 | 手数竞速 |

两个 bug 修复（`mcts.js:439-449`）：
1. 旧式 `(theirs − mine)` 在队友快走完时为负 → 惩罚队友头游；而掼蛋队友头游就是我方赢。
   改为「我方最快（自己或队友）vs 对方最快」，队友领先同样计正。
2. 手牌张数 ≠ 走完手数（10 张顺子 2 手，10 张散牌 10 手），改用 `estimateHands`（离走完还差几手）代理。

### 4.3 rollout 主循环（`mcts.js:455`）

- 无模型：打满 `maxSteps`（默认 80）步后走 `payoff`。
- 有模型（value_model）：缩短到 8 步（`mcts.js:458`），未分胜负用预测器估值收尾：
  `w × value + (1−w) × terminal`——8 步内真打完以真实名次为主（0.2/0.8），否则以预测器为主（0.6/0.4）。
- 收益量纲：value ∈ [0,1] 映射到 payoff 的 [−100,100]（`mcts.js:483`）。

---

## 5. 第三步：IS-MCTS 主体 `mctsRank`（`mcts.js:505`）

对每个候选，在 N 个采样世界里各做一次 rollout，取平均收益：

- 默认 `nWorlds=50`、`maxSteps=80`，但 v2/CFG 实际传 `mctsWorlds:25`（`decision_base.js:28`）。
- 每个世界复用同一个 `world`（`sampleWorld` 一次 → 对每个候选 `forkWorld`），保证公平对比。
- 候选若非法（`gamePlay` 失败）记 −1000；一手走完记 +100（`:529-533`）。
- 最后 `mctsScore = 累加 / mctsN`（`:539`）。
- 跟牌时额外评估「过」（`evalPass`，`:667`）：同样采样世界、我 pass 后继续 rollout；
  `passed.score > ranked[0].mctsScore` 就选过（`:657-660`）。这正对应「什么时候不顶牌/让下家过」的决策。

---

## 6. 确定性铁律（踩坑换来的）

`mcts.js:508-511`：**时间预算默认 `Infinity`（固定世界数），完全可复现**。
以前按 `Date.now()` 卡预算，同 seed 两次结果不同（胜负都翻）——机器忙闲成了隐式决策输入。
现在只有显式设 `GD_MCTS_TIME_BUDGET=1` 才恢复旧的时间行为（线上兜底用，离线自检绝不设）。
这就是 `check_determinism.mjs` 12/12 能逐字节一致的原因。
`resolveBudgetMs`（`:166`）每次调用读 env，便于线上临时开启而不重启（不改默认值）。
P1-B（2026-12-13）补充进程内覆盖值 `setBudgetOverrideMs`：由本机 loopback 管理钩子在线调值，
**未设覆盖时输出与上文逐字节一致**（详见 `reports/mcts-budget-admin-1213.md`）。

**世界数（`GD_V2_WORLDS`）定论（P1-D，2026-12-13）**：生产止血值 12 世界相对默认 25 世界，
跑满 400 对镜像（800 局、7 节点、err=0）得 **46.8%（374:426），95%CI [43.3%, 50.2%]，p=0.071**，
未达跑前锁定的负向门槛（≤47% 且 CI 上界<50%）→ **inconclusive**。四批证据方向一致偏弱但均不显著。
**v2 默认世界数仍为 25；生产 `GD_V2_WORLDS=12` 继续作为止血提速值**（约 2× 速度，棋力劣化未被证实）。
详见 `reports/v2-worlds-cap-1211.md` 终局 A/B 章节。

---

## 7. 递归防护（另一个踩坑点）

`seedCfgFor(tier)` + `mcts:false`（`mcts.js:35-43`）：候选种子走启发式打分，若把 `mcts:true`
原样带进去，就会 `decide → decideMCTS → 候选种子 → decide` 无限递归栈溢出。
所以剥离 MCTS 标志后再喂给启发式，让它吃到本档的 noise/thrift/bombFloor/tieEps，但不再自搜。
v2 侧同样在 `base.js:175` 把 `mctsWorlds:0, mctsBudget:0` 写死。
未传 `brainTier` 时兜底 3（旧行为，旧调用方零变化）。

---

## 8. 硬规则为什么压在 MCTS 之上

MCTS 是「平均收益」，但有几条**不能交给概率**的规则（`mcts.js:559-577`）：

1. **一手能走完 → 直接出**（`:559-561`）。
2. **队友领出 → 让权**（`:563-568`）：必须在「对手≤3张必压」之前判定——否则对手剩 3 张时会
   为了压对手而炸掉队友的牌（实测 14 次/40 局）。这正是你最初抱怨的「空放炸弹」之一。
3. **对手剩 ≤3 张且能压 → 必压**（`:570-577`），选最便宜的能压牌（反对无脑炸弹）。

这解释了 `playsBomb` 常量缺陷为什么「歪打正着」——那条恰好撑起了「队友领出永远 pass」，
直接修反而让 v1 显著变弱（46.1%，p=0.028）。结论见 `reports/fix-yield-bomb-1211.md`。

---

## 9. 强度与代价（A/B 实测，2026-12-11）

两轮 400 对 tier4 集群 A/B（7 节点，err=0）：

| 对比 | 胜率 | 结论 |
|---|---|---|
| v2 纯自有底座 vs 借 v1 | 45.6%（365:435，p=0.013） | 弱 4.4 点（重写量纲的代价） |
| v2+MCTS vs v2 纯底座 | 53.4%（427:373，p=0.056） | 强 3.4 点，补回大部分 |
| 粗略合成：v2+MCTS vs v1 | ≈48.6% | 残差约 1.4 点 |

**速度代价**：MCTS 注入后单轮从约 16 分钟涨到 75 分钟（约 4.7×）——v2 底座的
`estimateHands` 在 rollout 里调用更重。优化方向：缓存 estimateHands（待办，未做）。

---

## 10. 常见误解澄清

- ❌「MCTS 会让 AI 用高深策略算尽对手牌」→ ✅ 它把对手当**平均模型**，靠多次采样平均抵消随机性，rollout 越简单越好（`mcts.js:10-11`）。
- ❌「空放炸弹是 MCTS 不够深」→ ✅ 是硬规则缺失问题；MCTS 层有炸弹过滤+让权，真人样本约 1%，非高频。
- ❌「残局不顶牌要加深搜索」→ ✅ 对应「对手≤3张必压」硬规则 + payoff 手数竞速信号；真人样本低频（约 1.4%）。
- ❌「两个引擎共用 MCTS 就不独立」→ ✅ 搜索是公共设施，policy 各自注入；决策核心（启发式/量纲）完全独立。

---

## 参考文献

- 源码：`games/guandan/engines/shared/mcts.js`、`engines/v2/base.js`、`engines/v1/decision.js`、
  `engines/shared/decision_base.js`
- A/B 报告：`reports/v2-ownbase-1211.md`、`reports/v2-ownbase-mcts-1211.md`、`reports/fix-yield-bomb-1211.md`
- 架构报告：`reports/architecture-retro-1211.md`、`reports/v2-decoupling-assessment-1211.md`
