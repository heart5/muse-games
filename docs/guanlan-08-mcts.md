# 掼蛋 AI 工程 · 08 MCTS 讲透（信息集蒙特卡洛搜索）

> 定位：把 `games/guandan/engines/shared/mcts.js`（813 行）彻底讲明白——它是什么、为什么这样设计、
> 一次决策怎么走、收益怎么算、踩过哪些坑、两个引擎怎么共用。源码引用带 `文件:行号`。
> 最后更新：2026-12-16（两 P1 + 方案 A 性格上移后修订）。**本文只讲「是什么/为什么」；生产 HEAD、
> 现状快照以单一来源 `docs/L1-HANDOFF.md` §七为准**，本文不再写死某个 HEAD 作为当前值。

---

## 0. 一句话总纲

> **这不是传统棋类那种「把对手当最优、往深了搜索」的树搜索，而是「信息集蒙特卡洛」——
> 随机采样若干种「对手手牌的可能真相」，在每种真相里快速打一局到结束，统计每个候选动作的
> 平均收益，选平均分最高的。**

它要解的核心难题是掼蛋的**不完全信息**：你看不见另外三家的牌。如果假装知道对手牌、替他算
最优应对，会「越搜越错」。`mcts.js:1-14` 的开头注释把这个设计哲学写死了。

---

## 1. 它在引擎里的位置：共享工具，两个大脑

两个引擎共用 `engines/shared/mcts.js`（零 v1 依赖），但**共用的只是客观算法工具**——采样、复制、
PRNG、rollout 骨架、牌力转调；「怎么想、怎么评价」的引擎性格（收益权重、rollout 档位、必压阈值、
候选 topK）已全部改为 **profile 注入**，v1/v2 各持一份独立冻结 profile。
> 注：2026-12-15 上线的 v3 潜渊（guandan-rl 学习型）**不走 MCTS**（神经网络直出单步决策，经 HTTP 调
> HCX 常驻服务），故不在本手册覆盖范围内；本手册的「两个引擎」指 v1/v2。v3 保留但不建议启用
> （400 对 A/B 44.8% 显著负向，让权补丁 100 对 37% 无正向已 revert；现状见 `L1-HANDOFF.md` §七）。

```mermaid
flowchart LR
  V1["v1 磐石 · decision.js + V1_MCTS_PROFILE"] -->|"policy + profile"| MCTS
  V2["v2 谋定 · base.js + V2_MCTS_PROFILE"] -->|"policy + profile"| MCTS
  MCTS["shared/mcts.js · 客观工具内核"] --> R["采样世界 → rollout → 平均收益"]
  R --> A["选最高分动作"]
```

- 只在 **tier 4/5**（高手/大师档）启用。`decision_base.js:28-29`：
  `4: {mcts:true, mctsWorlds:25, mctsBudget:80}`、`5: {... belief:true}`。
  tier 1-3 是纯启发式，不进 MCTS。
- v1 注入自己的 `decide/decideWithCfg` 与 `V1_MCTS_PROFILE`（`v1/decision.js:20`、`v1/decision.js:209-225`）；
  v2 注入 `V2_MCTS_PROFILE`（`v2/base.js:39`）与自有策略。**同一套客观工具、两套独立性格**——
  这才是「引擎独立发展」的准确落点（旧文「同一套搜索策略」的说法已作废，详见第 11 节）。
- v2 的接入口：`v2.js:83-86` 的 `coreDecide`，tier≥4 → `ownBaseMCTS({...CFG[tier], mcts:true})`；
  `v2/base.js:200-233` 的 `decideWithMCTS` 组装 opts（含 `profile: V2_MCTS_PROFILE`）并调用共享 `decideMCTS`。

---

## 2. 一次决策的完整流程

顶层入口 `decideMCTS(game, seat, opts)`（`mcts.js:661`），五步：

```mermaid
flowchart TD
  S1["① 硬规则先行<br/>一手走完直接出 / 让队友 / 对手≤3张必压"] --> S2
  S2["② 候选来源<br/>本档启发式首选 + 张数最多的补漏，凑 3~5 个"] --> S3
  S3["③ 采样 N 个世界<br/>未知牌随机分给对手，按其剩余张数"] --> S4
  S4["④ 每世界×每候选 rollout<br/>我先出这手→快速打到结束→记收益"] --> S5
  S5["⑤ 按平均收益排序<br/>跟牌时把'过'也当候选一起评估"]
```

**关键反直觉点**：MCTS 在这里**不做「从零选动作」**，而是「**验证启发式推荐**」。
`mcts.js:696-707` 写得很直白——先用本档启发式拿到首选（覆盖全、经验老到），再补几个
"张数最多"的防漏大牌型（候选上限由 profile 的 `topK` 注入，默认 5，见 `mcts.js:749`），
MCTS 只在这 3~5 个候选里做平均收益验证。这是「有限候选 + 平均验证」，不是「全树展开」。

---

## 3. 第一步：世界采样

| 环节 | 实现 | 位置 |
|---|---|---|
| 已出牌集合 | `playedCardIds(game)` | `mcts.js:91` |
| 未知牌池 | `unknownPool(game, seat)`：全副 108 张 − 我的手牌 − 已出牌 | `mcts.js:107` |
| 采样一个世界 | `sampleWorld`：未知池随机分给另外 3 家，每家按当前剩余张数发牌 | `mcts.js:140` |
| 进贡牌 | 仍在未知池——因为我不知道对手哪张是贡来的（正确） | `mcts.js:107`（池构造） |
| 可复现 | `makeRng(seed)`，默认固定种子 `20261130` | `mcts.js:260` |

tier5 可走信念采样（由 v1 注入 `beliefWorld`，`belief:true`；见 `L1-HANDOFF.md` §七）；
无信念时纯随机。**绝对估值模型（value model）已被 A/B 判死并从模块中移除**——`mcts.js:23` 明确
「不再保留任何 value 估值分支，rollout 始终走满步数 + payoff」，旧文「有 value_model 时…」的说法已过时。
`mcts.js:191` 的 `validateWorld` 是单测用的自洽校验（每家张数对、无重复、不与我的牌/已出牌重叠）。

---

## 4. 第二步：rollout 与收益函数（核心）

### 4.1 模拟策略 `greedyMove`（`mcts.js:370`）

目标不是最强，而是「像正常人且极快」。默认 rollout 档位 = `DEFAULT_MCTS_PROFILE.rolloutPolicy='tier2'`
（`mcts.js:44`，方案 A 后由 profile 注入；旧文写死的 `ROLLOUT_POLICY` 常量已删除）：
tier3 单步约 30ms 跑不动 50 世界×80 步，greedy 又太弱模拟出来不像人，tier2 单步约 0.35ms
且带 teamplay/bombGuard，是「够强又够快」的折中。领出时用 `pickFastestLead`（`mcts.js:356`）
挑甩牌最多的一手，让顺子/连对/钢板参与竞争。

### 4.2 收益函数 `payoff`（`mcts.js:527`）——修过两个经典 bug

终局名次映射与手数权重现在都来自 profile（`mcts.js:35-42`，默认值 = 旧写死值）：

| 局面 | 收益信号 | 量纲 |
|---|---|---|
| 终局·我方一游 | 直接判赢 | `rankFirst` = +100 |
| 终局·我方名次优于对手 | 名次越靠前分越高 | `rankSecond` − best×`rankStep`（+60 ~ +55） |
| 终局·我方劣于对手 | 名次越靠后分越低 | `rankLose` + best×`rankStep`（−60 ~ −55） |
| 终局·对方先走完 | 判负 | `oppFinish` = −100 |
| 未分胜负 | (对方手数 − 我方最快手数) × 权重 | `handDiffWeight` = 0.25 手数竞速 |

两个 bug 修复（`mcts.js:540-556` 的 payoff 结构）：
1. 旧式 `(theirs − mine)` 在队友快走完时为负 → 惩罚队友头游；而掼蛋队友头游就是我方赢。
   改为「我方最快（自己或队友）vs 对方最快」，队友领先同样计正。
2. 手牌张数 ≠ 走完手数（10 张顺子 2 手，10 张散牌 10 手），改用 `estimateHands`（离走完还差几手）代理。

### 4.3 rollout 主循环（`mcts.js:562`）

- **始终打满 `maxSteps`（默认 80）步后走 `payoff`**（`mcts.js:563-582`）。
- **绝对估值模型（value_model）已被 A/B 判死（67.5%→25%）并移除**：`mcts.js:23` 明确不再保留任何
  value 估值分支，旧文「8 步 + `w×value+(1−w)×terminal` 融合」的描述已作废。
- 必压阈值 `blockOppLeftMax`（默认 3）已由 profile 注入（`mcts.js:46`），供 `cheapMove`/rollout 使用。

---

## 5. 第三步：IS-MCTS 主体 `mctsRank`（`mcts.js:601`）

对每个候选，在 N 个采样世界里各做一次 rollout，取平均收益：

- 默认 `nWorlds=50`，但 CFG 实际传 `mctsWorlds:25`（`decision_base.js:28`）；`maxSteps` 默认 40
  （`mcts.js:604`）。
- 每个世界复用同一个 `world`（`sampleWorld` 一次 → 对每个候选 `forkWorld`），保证公平对比。
- 候选若非法（`gamePlay` 失败）记 −1000（`:639`）；一手走完记 `profile.payoff.rankFirst`（默认 +100，`:642`）。
- 最后 `mctsScore = 累加 / mctsN`（`:651`）。
- 跟牌时额外评估「过」（`evalPass`，`mcts.js:787`）：同样采样世界、我 pass 后继续 rollout；
  `passed.score > ranked[0].mctsScore` 就选过（`mcts.js:775-776`）。这正对应「什么时候不顶牌/让下家过」的决策。
- **P1-2 关联**：flag 开时 `mctsRank` 把本轮采样的 `worldsOut` 挂在结果上（`mcts.js:653`），
  `evalPass` 复用同批世界（`:805`）；flag 关时 `mctsRank` 零额外开销、逐字节等价。详见第 11 节。

---

## 6. 确定性铁律（踩坑换来的）

`mcts.js:605-612`：**时间预算默认 `Infinity`（固定世界数），完全可复现**。
以前按 `Date.now()` 卡预算，同 seed 两次结果不同（胜负都翻）——机器忙闲成了隐式决策输入。
现在只有显式设 `GD_MCTS_TIME_BUDGET=1` 才恢复旧的时间行为（线上兜底用，离线自检绝不设）。
这就是 `check_determinism.mjs` 12/12 能逐字节一致的原因。
`resolveBudgetMs`（`mcts.js:230`）每次调用读 env，便于线上临时开启而不重启（不改默认值）。
P1-B（2026-12-13）补充进程内覆盖值 `setBudgetOverrideMs`（`mcts.js:222`，本机 loopback 管理钩子在线调值），
**未设覆盖时输出与上文逐字节一致**（详见 `reports/mcts-budget-admin-1213.md`）。
**P1-1（2026-12-16）补了一条新路**：若将来生产要设正数时间预算，可开 `GD_MCTS_FIXED_BUDGET=1`
把毫秒预算换算成固定 world×候选评估计数（`MS_PER_EVAL=4`，`mcts.js:253-256`），彻底消除墙钟漂移；
默认关，逐字节等价；flag 关确定性 5/6 BAD vs 开 6/6 全绿。详见第 11 节。

**世界数（`GD_V2_WORLDS`）定论（P1-D，2026-12-13）**：生产止血值 12 世界相对默认 25 世界，
跑满 400 对镜像（800 局、7 节点、err=0）得 **46.8%（374:426），95%CI [43.3%, 50.2%]，p=0.071**，
未达跑前锁定的负向门槛（≤47% 且 CI 上界<50%）→ **inconclusive**。四批证据方向一致偏弱但均不显著。
**v2 默认世界数仍为 25；生产 `GD_V2_WORLDS=12` 继续作为止血提速值**（约 2× 速度，棋力劣化未被证实）。
详见 `reports/v2-worlds-cap-1211.md` 终局 A/B 章节。

---

## 7. 递归防护（另一个踩坑点）

候选种子走启发式打分，若把 `mcts:true` 的档位配置原样带进去，就会
`decide → decideMCTS → 候选种子 → decide` 无限递归栈溢出。正解是**剥离 MCTS 标志后再喂给启发式**：

- `mcts.js:63-80`：旧的 `seedCfgFor(tier)` 导出已移除（决策配置归引擎层，能力层只消费注入值）；
  候选种子改用调用方注入的 `opts.seedCfg`，经 `heuristicDecideWithCfg`（`mcts.js:71`）在本地重放
  风格覆盖，且 `policy.decideWithCfg(..., 3)` 写死 tier3 打分——让它吃到 noise/thrift/bombFloor/tieEps，
  但不再自搜。
- v1 侧 `v1/decision.js`、v2 侧 `v2/base.js:203` 各自组装 `seedCfg`，显式 `mcts:false, mctsWorlds:0, mctsBudget:0`。
- 未传 `brainTier` 时兜底 3（`mcts.js:727`，旧行为，旧调用方零变化）。

> 旧版本本文写「`seedCfgFor(tier)` 在 `mcts.js:35-43`」已失效——该函数已被移除，勿照抄。

---

## 8. 硬规则为什么压在 MCTS 之上

MCTS 是「平均收益」，但有几条**不能交给概率**的规则（`decideMCTS`，`mcts.js:675-693`）：

1. **一手能走完 → 直接出**（`:675-677`）。
2. **队友领出 → 让权**（`:679-684`）：由引擎层经 `policy.shouldYield` 注入，必须在
   「对手快走完必压」之前判定——否则对手剩 3 张时会为了压对手而炸掉队友的牌（实测 14 次/40 局）。
   这正是你最初抱怨的「空放炸弹」之一。
3. **对手剩 ≤N 张且能压 → 必压**（`:686-693`），N 由 profile 的 `blockOppLeftMax` 注入（默认 3）；
   选最便宜的能压牌（反对无脑炸弹）。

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
- ❌「两个引擎共用 MCTS 就不独立」→ ✅ **共享的是工具不是性格**：客观算法（采样/复制/PRNG/rollout 骨架/牌力转调）是公共设施；policy、seedCfg 和 MCTS profile（收益权重/rollout 档/必压阈值/topK）各自注入，v1/v2 各持独立冻结 profile。决策核心完全独立。

---

## 11. 2026-12-16 治理：两个 P1 + 方案 A（性格上移）

> 本节回应一个反复出现的架构忧虑：「endgame 共享没问题，MCTS 共享让人犹豫」。
> 一句话结论：**endgame 共享的是「答案」（客观题，唯一解）；MCTS 共享的是「工具」（客观算法），
> 不是「性格」（怎么想、怎么评价）。** 性格已用 profile 注入隔离，不必复制两份 mcts.js。

### 11.1 两个 P1（bug → 修法 → flag → A/B 结论）

| 项 | bug | 修法 | flag（默认） | A/B 结论 / 裁决 |
|---|---|---|---|---|
| **P1-2** 过/出采样世界不一致 | `mctsRank`(`mcts.js:613` `makeRng(seed)`) 与 `evalPass`(`:796` `makeRng(seed ^ 0x9e3779b9)`) 用不同种子，导致「出牌」与「过牌」在**不同采样世界**上比较收益 | `GD_MCTS_PASS_SAME_WORLD`（默认 0）：关=异或种子逐字节等价；开=`mctsRank` 收集本轮 worlds（`:653`）传给 `evalPass` 复用（`:805`） | 默认 **0** | 集群 400 对（v1 tier3，7 节点，err=0）= **50.0%（400:400）**，CI[46.5,53.5] 跨 50 → 中性/inconclusive。**不启用** |
| **P1-1** 墙钟预算破坏确定性 | `resolveBudgetMs` + `Date.now()` deadline（`mctsRank` 的 `:609/624-626`、`evalPass` 的 `:792/798-800`），设正数 `GD_MCTS_TIME_BUDGET` 时同 seed 因负载不同采样世界数不同 | `GD_MCTS_FIXED_BUDGET`（默认 0）：关=墙钟逐字节等价；开=正预算按 `MS_PER_EVAL=4`（`:253`）折算为固定 world×候选评估计数，按计数 break（`:624-626`）。管理钩子 `setBudgetOverrideMs` 保留、flag 开仍生效 | 默认 **0** | 确定性：flag 关 `GD_MCTS_TIME_BUDGET=3` → **5/6 BAD**，开 → **6/6 全绿**；集群 400 对 = **47.6%** 中性 → **不启用** |

两者都默认关 ⇒ 当前线上棋力不变、既有 400 对基准不被污染；将来若生产要设正数时间预算，再启用 P1-1 并补 v2 独立 A/B。详见 `reports/mcts-p1-pair-closeout-1216.md`。

### 11.2 方案 A：性格参数 profile 注入（逐字节等价）

- **shared/mcts.js** 新增导出 `DEFAULT_MCTS_PROFILE`（`Object.freeze`，`mcts.js:33-50`）与
  `resolveProfile()`（`:53`）；原先写死的 4 处性格常量全部改为 `opts.profile` 注入，默认值逐项等于旧写死值：
  ①payoff 权重（rankFirst/rankSecond/rankStep/rankLose/oppFinish/handDiffWeight）
  ②默认 rollout 档 `tier2`（删除写死的 `DEFAULT_ROLLOUT_POLICY`）
  ③硬规则「对手剩 ≤N 必压」阈值 `blockOppLeftMax=3`
  ④候选 `topK=5`。
- **v1/decision.js:20** 新增 `V1_MCTS_PROFILE`（冻结）、调用时传 `profile`（`:209-225`）；
  **v2/base.js:39** 新增 `V2_MCTS_PROFILE`（冻结）、`decideWithMCTS` 传 `profile`（`:218`）。
  两端初值相同，结构分离是为将来各自独立调参铺路。
- **逐字节等价证据**：改动前采固定 seed 基线快照（决策 3 线 + 排名 2 档 + payoff 6 口径），改动后
  四路 deepEqual 基线全过（不传 profile / 传 DEFAULT / 传 V1 / 传 V2，彼此一致）；反证——改
  `rankFirst` 7→ 收益 100 变 7、`blockOppLeftMax` 3→1→ 对手剩 2 张不再必压；源码断言 shared 不 import
  任何引擎、无写死常量残留。
- **实战冒烟**：方案 A 部署后（生产 HEAD `3695de1`），集群 120 对 tier3 vs tier5（v1）低档胜率
  **45.0%（54:66）**，err=0，与权威基线 45.7%±5 一致（偏差 0.7pp），无崩溃无异常。
- 验收：`npm test` 231/231、契约 14/14、L0 模块 16/16、`check_determinism --groups 12` 12/12。
  详见 `reports/mcts-profile-planA-1216.md`、`reports/mcts-planA-closeout-1216.md`。

### 11.3 为什么 endgame 可以共享、MCTS 只共享工具

- **endgame** 解的是「这手牌最少几手出完」——**客观题、唯一答案**，共享函数即共享答案，
  各引擎调用结果一致，不涉及「谁怎么想」。
- **MCTS** 骨架里混着两类东西：客观机制（采样/复制/PRNG/rollout 骨架/`cardPower` 转调，
  共享合理）与引擎性格（怎么评价局面、用什么档位模拟、何时必压、看几个候选）。
  方案 A 把后者全部上移到各引擎的冻结 profile，shared 只留前者 ⇒ 保持了积木化，又不牺牲三引擎
  （v1/v2/v3）独立发展。v3 走 Python 天然独立。
- 诊断与方案评估（为何不选「复制两份 mcts.js」/「shared 降为纯工具库」）见
  `reports/mcts-sharing-diagnosis-1216.md`。

---

## 参考文献

- 源码：`games/guandan/engines/shared/mcts.js`（813 行）、`engines/v2/base.js`、`engines/v1/decision.js`、
  `engines/shared/decision_base.js`
- A/B 报告：`reports/v2-ownbase-1211.md`、`reports/v2-ownbase-mcts-1211.md`、`reports/fix-yield-bomb-1211.md`、
  `reports/v2-worlds-cap-1211.md`
- 架构报告：`reports/architecture-retro-1211.md`、`reports/v2-decoupling-assessment-1211.md`
- 2026-12-16 治理报告：`reports/mcts-sharing-diagnosis-1216.md`、`reports/mcts-p1-pair-closeout-1216.md`、
  `reports/mcts-profile-planA-1216.md`、`reports/mcts-planA-closeout-1216.md`
- 现状快照单一来源：`docs/L1-HANDOFF.md` §七（本文不写死生产 HEAD）
