# 方案 A 落地报告：MCTS 性格参数上移到各引擎 profile（2026-12-16，C2 执行）

> 依据 `reports/mcts-sharing-diagnosis-1216.md` 推荐的方案 A：**保留 shared 内核、把 4 处写死的引擎性格上移到各引擎 profile，默认值逐字节等价**。本轮不动默认行为、不新增 flag、不碰治理/集群/权威清单文件、不 commit。

## 一、结论先行

- shared/mcts.js 现只保留客观算法（世界采样 / 复制 / PRNG / rollout 骨架 / cardPower）。4 处性格改为 `opts.profile` 注入，缺省逐项回落到改动前的写死值。
- v1、v2 各声明一份独立 profile 常量（`V1_MCTS_PROFILE`/`V2_MCTS_PROFILE`），初值相同（= 历史写死值），结构分离为将来各自调参铺路。v3 走 Python，不受影响。
- **逐字节等价已用「改动前快照」证明**：不传 profile、传 shared 默认、传 v1、传 v2 四路输出全部等于改动前基线。
- 全部测试绿：guandan node 146/146；`check_determinism --groups 12` 12/12；`npm test` 231/231（契约 14/14、L0 16/16、账本自洽）。

## 二、改动文件（仅限约定范围）

| 文件 | 改动 |
|---|---|
| `games/guandan/engines/shared/mcts.js` | 新增导出 `DEFAULT_MCTS_PROFILE` + 内部 `resolveProfile()`；4 处性格参数改为从 profile 读取，保留写死值作默认；把 `opts.profile` 贯穿 `decideMCTS → mctsRank/evalPass → rollout → greedyMove/cheapMove → payoff`。 |
| `games/guandan/engines/v1/decision.js` | 顶部新增 `V1_MCTS_PROFILE`（冻结常量），`decideWithCfg` 调用 `mctsDecide` 时传 `profile: V1_MCTS_PROFILE`。 |
| `games/guandan/engines/v2/base.js` | 新增 `V2_MCTS_PROFILE`（冻结常量），`decideWithMCTS` 构造 opts 时传 `profile: V2_MCTS_PROFILE`。 |
| `games/guandan/mcts_profile.test.js` | 新增：四路逐字节等价 + 结构性解耦 + 4 参数生效性断言（10 例）。 |
| `reports/mcts-profile-planA-1216.md` | 本报告。 |

**未触碰**：endgame/identify/game/tribute、`L0_CONTRACT.json`、`dsh.experiments.json`、`dsh.cluster.json`、`tools/`、`platform/`、`public/`、其他 docs/reports。工作区原有的 P1-2/P1-1 未提交改动（`GD_MCTS_PASS_SAME_WORLD`、`GD_MCTS_FIXED_BUDGET`、`setBudgetOverrideMs` 等）与账本/cluster/权威清单新旗**全部原样保留**，本轮只在 mcts.js 的另外几段（性格参数）做改造，同文件不同段共存。

## 三、4 处参数新旧对照

| # | 参数 | 改动前（写死） | 改动后（注入，默认=写死值） |
|---|---|---|---|
| ① | 收益函数 payoff 权重 | `100` / `60 - best*5` / `-60 + best*5` / `-100` / `*0.25`（mcts.js payoff 段） | `profile.payoff.{rankFirst=100, rankSecond=60, rankLose=-60, rankStep=5, oppFinish=-100, handDiffWeight=0.25}`；`payoff(g,seat,profile)` 新增第 3 参；`mctsRank` 一手走完分 `sc=profile.payoff.rankFirst` |
| ② | 默认 rollout 策略档位 | `const DEFAULT_ROLLOUT_POLICY='tier2'`，两端都不传 `opts.rolloutPolicy` | 删除写死常量，默认落 `DEFAULT_MCTS_PROFILE.rolloutPolicy='tier2'`；`rollout`/`greedyMove` 在 `opts.rolloutPolicy` 未显式设置时回落到 `profile.rolloutPolicy` |
| ③ | 硬规则「对手剩≤3 必压」 | `if (prev && oppMin <= 3)`；cheapMove 内 `if (oppLeft <= 3)` | `profile.blockOppLeftMax`（默认 3），贯穿 `decideMCTS` 与 `cheapMove`（经 `greedyMove` 第 6 参 → `rollout`） |
| ④ | 候选 topK 默认值 | `opts.topK ?? 5` | `opts.topK ?? profile.topK`（默认 5）；显式 `opts.topK` 仍优先，兼容 v2 的 `GD_V2_TOPK`/`GD_V2_TOPK_UP` 注入 |

注：①②③④ 的「默认=写死值」由 `resolveProfile()` 保证；profile 可只覆盖其中一段，缺省字段逐项合并回落默认。

## 四、v1 / v2 profile 内容

两份常量结构相同、取值相同、对象身份不同（`V1 !== V2`，各自 payoff 子表也独立），均 `Object.freeze`：

```js
payoff:    { rankFirst:100, rankSecond:60, rankLose:-60, oppFinish:-100, rankStep:5, handDiffWeight:0.25 }
rolloutPolicy: 'tier2'
blockOppLeftMax: 3
topK: 5
```

- shared 同时导出 `DEFAULT_MCTS_PROFILE`（同上值）供测试与默认回退。
- `resolveProfile()` 只从 `DEFAULT_MCTS_PROFILE` 与调用方 `opts.profile` 取数；源码级断言确认 shared **不 import 任何引擎**（v1/v2/v3、decision_base）。

## 五、逐字节等价证据

### 5.1 基线采集（改动前）
在编辑 mcts.js **之前**，用固定 seed 采集快照脚本输出（`setRng(()=>0.5)`，`opts={seed:777, worlds:12, maxSteps:12, brainTier:3, policy:注入}`）：
- 决策线：`mcts-lead`（领出）、`mcts-play`（跟牌）、`block`（对手剩 2 张必压）；
- 排名线：`mctsRank` 两档候选分数 + worldsUsed；
- payoff 线：6 种口径（一游赢 / 名次落后 / 第二赢 / 第三输 / 对方先走完 / 未分胜负手数差）。
- 连跑两次输出完全一致，确认基线本身确定。

基线样例：`decideLead.cards=["♠3_0","♥3_0","♣4_0","♦4_0","♠5_0","♥5_0"]`；`rankLead.scores=[-0.020833…, -0.020833…, 0.479166…, -0.020833…]`；`payoff.win=100, winSecond=50, midgame=1`。

### 5.2 改动后四路对照（全部 deepEqual 基线）
| 口径 | 结果 |
|---|---|
| 不传 profile | == 基线 ✓ |
| 传 `DEFAULT_MCTS_PROFILE` | == 基线 ✓ |
| 传 `V1_MCTS_PROFILE` | == 基线 ✓ |
| 传 `V2_MCTS_PROFILE` | == 基线 ✓ |
| 四路彼此 deepEqual | ✓ |

基线快照已内嵌进 `games/guandan/mcts_profile.test.js` 作为回归断言（10 例全绿）。

### 5.3 注入生效性反证（防止「注入但没用」）
- payoff：只改 `rankFirst=7` → 一游收益从 100 变 7，不传仍 100。
- blockOppLeftMax：阈值从 3 改 1 → 对手剩 2 张时不再触发 `block`，走 MCTS 决策线。
- topK：`opts.topK` 显式覆盖仍优先，profile 默认 5 可回退。
- 结构性：v1/v2 profile 非同一对象、子表独立、均已冻结；shared 源码无引擎 import、无旧写死常量残留。

## 六、测试结果

| 套件 | 结果 |
|---|---|
| `node --test games/guandan/*.test.js` | 146/146 通过，0 失败 |
| `node tools/check_determinism.mjs --groups 12` | 12/12 组两次逐字节一致 |
| `npm test` | 231/231 通过（契约 14/14、L0 模块 16/16、账本自洽）；exit 0 |
| `node --test games/guandan/mcts_profile.test.js` | 10/10 通过 |

## 七、A/B 建议

因为默认逐字节等价（§5 快照证据），**理论上无需 A/B**——旧 400 对结论的归因基准未被污染。是否再跑一次 **120 对冒烟** 交由主控决定：
- 建议做：仅作为「集成未破坏」的低强度确认（v1/v2 均传 profile 后整链仍等价），非强度/胜负验证。
- 非必须：若时间与配额紧张，可凭本报告的四路快照 + 231/231 测试 + 确定性 12/12 直接放行。

## 八、git diff --stat

```
 games/guandan/engines/shared/mcts.js | 158 ++++++++++++++++++++++++++++-------
 games/guandan/engines/v1/decision.js |  21 ++++-
 games/guandan/engines/v2/base.js     |  21 +++++
 3 files changed, 169 insertions(+), 31 deletions(-)
```
新增（未跟踪）：`games/guandan/mcts_profile.test.js`（193 行）、本报告的当前文件。
工作区另有 P1-2/P1-1 原有未提交改动与 3 份 P1 报告保持原样（非本轮产生，未改动）。

> 本轮未 commit；未碰生产端口、集群与治理文件。后续若 v1/v2 要独立调参，只需各自改自己的 `*_MCTS_PROFILE`，shared 永留客观算法工具。
