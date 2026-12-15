# 掼蛋 AI 工程 · 02 基座手册（L0 共享服务）

> 定位：L0 的**操作手册**。回答「有哪些共享能力、门禁怎么跑、确定性怎么保证」。
> 给后续开发照着做。规则来源见 `guandan-l0-governance.md`，施工细节见阶段报告。

## 一、L0 解决什么

把散落多处的共享能力收敛为唯一出口，受契约保护，任何改动可机器校验。

## 二、核心共享能力

| 能力 | 文件 | 作用 |
|---|---|---|
| 牌力唯一出口 | `evaluation.js` | `power` / `powerOf(rank,level)` / `cardValue` / `naturalValue`；禁止其他文件内联数值字面量 |
| 牌型识别 | `identify.js` | 牌型判定，67/67 自检（含顺子两个陷阱） |
| 规则引擎 | `rules.js` / `actions.js` | 出牌合法性、牌型比较 |
| 回放 | `replay.js` | 对局重放、错牌分析，统一用 evaluation 牌力尺 |
| 竞技场基线 | `arena_core.mjs` / `baseline.mjs` | 确定性配对镜像跑分 |
| 能力声明 | `capabilities.js` | 风格旋钮清单、预设、归一化 |
| 计分规则 | `scoring.js` | `scoreDeltas(game)` / `scoreDeltaFor(game,seat)`：头游+3/队友+2/第二−1/其余−2；无 winnerSeat 全返 0。积分落库与结算亮分的唯一事实源（2026-12-15 上线） |
| 可复现 RNG | `foundation/rng.js` | `setRng`/`rnd`/`TIERS` 单例；decide 与工具共用（P-1） |
| 客观牌能力 | `foundation/enumeration.js` | `enumeratePlays`/`estimateHands`/牌计数；客观函数快照哈希 `99ee94df…`（P-1） |
| 共享残局求解 | `foundation/endgame.js` | 目标函数纯事实，目标态无墙上时钟（P-1） |
| 概率事实推断 | `foundation/belief.js` | 无 v1 偏好的信念推断（P-1） |

> 以上 foundation 四项是引擎解耦重构（2026-12-10）后新增的 L0 客观底座，对 `engines/v1/*` 零 import。
> 决策逻辑（CFG/decide/decideWithCfg/shouldYieldToPartner/styleToTier）在 `engines/v1/decision.js`，引擎文件不在 L0 契约内。

**铁律 12（牌力唯一出口 `evaluation.js`）本轮遵循情况**：L0 牌型六处硬错修复（B1–B6，
`reports/l0-rules-hardfix-1215.md`）中，级牌炸按级牌值比较——`detectBomb` 直接复用 `evaluation.js`
的 `LEVEL_CARD_VALUE=800`（经 `cardPower()` 转调），**没有在任何规则文件复制/内联该数值定义**；
普通炸仍走自然点数，`actions.inferLevel` 未改。这是「禁止其他文件内联数值字面量」的一次正面落地。

## 三、契约机制（把铁律变成机器门禁）

`games/guandan/L0_CONTRACT.json`：14 个文件的 SHA-256 + 保护级别（原底座 10 项 + foundation 新增 4 项，只锁基础设施；
v1/v2 引擎文件已移出契约，由引擎自有 A/B 门禁负责）。

```bash
node tools/check_contract.mjs        # 14/14，文件字节被改即 FAIL
node tools/check_l0_modules.mjs      # 16/16，含 identify 67/67
```

受保护文件一旦改动，必须同步更新契约里的 hash（铁律 13），否则门禁 FAIL。

**本轮（2026-12-15/16 全层修复）契约状态**：条目数仍为 **14 项**，其中 `belief.js` / `endgame.js` /
`identify.js` / `game.js` / `tribute.js` 五项的哈希已随本轮修复更新（对应信念层重构、`GD_ENDGAME_SUIT_KEY`
花色串键、L0 牌型六处硬错）；**具体哈希值以 `L0_CONTRACT.json` 当前值为准**，本文不抄录。
本轮末次验收：`npm test` 231/231、契约 14/14、L0 模块 16/16、账本自洽、`check_determinism` 12/12。
施工细节见 `reports/l1-belief-refactor-1215.md`、`reports/endgame-suit-key-c1-1216.md`、
`reports/l0-rules-hardfix-1215.md`。

## 四、确定性门禁（铁律 11，血泪换来的）

### 背景：L0 期间基线是「碰巧稳定」

2026-12-06 实测发现：同 seed 连跑两次，12/12 局结果不同，连胜负都翻转。
根因是决策路径读了墙上时钟：

| 文件 | 原问题 | 修复 |
|---|---|---|
| `endgame.js` | 残局求解按 `Date.now()` 卡 50ms | 改 `NODE_BUDGET=6000` 节点预算 |
| `belief.js` | ESS 重采样带「<5ms」时钟闸门 | 去掉时钟闸门，只用 ESS 比例 |
| `ai_mcts.js` | `timeBudgetMs` 随负载漂移 | 默认 `Infinity`，`GD_MCTS_TIME_BUDGET=1` 恢复旧行为 |

### 门禁命令

```bash
node tools/check_determinism.mjs            # 12 组，默认
node tools/check_determinism.mjs --groups 30 # 大改动加样本
```

判定：每组 `(seed, tiers)` 跑两遍完整对局，逐字节比
`winner/steps/history/剩余手牌/阶段/结果`。任一不一致即 FAIL。

**反向验证**：注入 `Date.now()` 到残局预算，应 6/12 组失败——证明门禁真能抓问题。

### 决策路径时钟禁令（铁律 11 姊妹条）

决策路径禁止 `Date.now()` / `performance.now()` 参与判定分支。
仅允许用于统计/日志（结果不参与决策）。需要时间预算兜底时用显式 env 开关，默认关。

## 五、基线权威值

- 权威：45.7% ±5（tier3 vs tier5，配对镜像，`mctsBudget=1e9`）
- 文件：`docs/baseline.json`（禁止改）、`docs/baseline-trend.jsonl`（只追加）
- 常用：`node tools/baseline.mjs --games 40`（日常）/ `--games 120`（验收）
- 归属自检：A@B / B@A 互补，偏差超窗口即 FAIL

**40 局偶发 FAIL 的处理**：先做同批 seed 新旧行为对照再下结论。
L1-4 曾遇 40 局 52.5% FAIL，但同批旧行为 55.0% 也 FAIL——证实是种子批次偏斜，非代码退化。

## 六、rollout 中立性（L1-2a 定档）

MCTS rollout 的模拟策略（`greedyMove`）**不消费风格旋钮**，固定 tier2/3。
理由：rollout 模拟四家出牌，是世界模拟器，不是「我」的决策；让风格污染 rollout
等于假设对手也跟我同风格，这是对手模型假设，不是风格。

重新考虑的触发条件：风格与 balanced 胜率差 >10 点 / 回放显示风格在同风格假设下更优 /
真人数据发现中立性导致风格失效。若改，须 ≥400 局配对镜像 + 空对照 + 归属自检。

## 六·补、共享底座的边界（方法论，2026-12-16 定档）

本轮治理沉淀出一条判断「什么可以共享」的通用方法，与 rollout 中立性一脉相承：

- **客观题可共享**：有唯一正确答案的能力（如 `endgame.js` 解「最少几手出完」）适合做 L0 共享底座，
  共享的是**答案**——各引擎调用同一函数、结果一致，不涉及「谁怎么想」。
- **含引擎性格的策略要 profile 注入**：搜索/评价里凡是「怎么想、怎么评价」的部分（rollout 档位、
  收益权重、硬规则阈值、候选 topK），不能写死在共享层，应由各引擎以冻结 profile 声明、逐项注入；
  共享层只留客观算法工具（采样/复制/PRNG/rollout 骨架/牌力转调）。默认表逐项等于旧写死值 ⇒ 不传
  profile 时逐字节等价。落地见 `guanlan-08-mcts.md` 的「方案 A」与
  `reports/mcts-sharing-diagnosis-1216.md`。

## 七、日常三门禁（起跑线确认）

```bash
node tools/check_contract.mjs        # 14/14
node tools/check_l0_modules.mjs      # 16/16
node tools/check_determinism.mjs     # 12/12
node tools/baseline.mjs --games 120  # 基线断言
```

四者全绿才算起跑线干净。dev 全跑；prod 按分工只做秒级落地核对，不跑计算类门禁。
