# v2「谋定 Tactician」决策链代码地图（只读梳理）

- 日期：2026-12-10；代理：代码地图子代理；任务来源：`docs/ai-optimization-1210.md`
- 范围：`games/guandan/engines/v2.js`、`games/guandan/engines/v2/*.js`，回落 `games/guandan/ai.js`（tier2 启发式 / MCTS）、`games/guandan/endgame.js`；进贡 `games/guandan/tribute.js`；调度 `platform/ws.js`、`games/guandan/game.js`。
- 约束：只读梳理，未改任何代码/文档；不确定处标「需确认」。行号均为当前工作树（SHA 与 L0_CONTRACT 一致，见 §4.1）。

---

## 0. 结论速览（对应三类错误）

| 错误 | 最可能的落点（按嫌疑排序） | 证据 |
|---|---|---|
| ① 空放炸弹（不该炸时炸） | **(a) `ai.js` L594-610 炸弹打分 + L725-737 概率拦截：tier2 的 `myCards<=6`/`oppMin<=3` 两条"正当理由"没有检查"队友已领且安全"，且炸弹候选排序靠 `score-=100` 与 `bombFloor` 随机，存在抽样路径；(b) MCTS 候选筛选 `ai_mcts.js` L620-638 只按张数/牌力排序，炸弹权重 `ab?1:0` 仅"末位"，`mctsRank` 的 payoff 无炸弹惩罚项，MCTS 仅靠种子启发式带 bombGuard；(c) `shouldYieldToPartner` 在 `ai.js:511` 调用**未传 playCards**，导致 P0/P1 两条防炸队友分支（L780-793）事实上失效，只剩 P2/P3；v1 的 `ai_mcts.js:562` 同样未传。** | ai.js:509-513,594-610,690-700,725-737,761-809；ai_mcts.js:562,583-585,620-638,644-657,417-445 |
| ② 残局不顶牌（最后没几张时出小牌让下家过） | **`endgame.js` `solveEndgame`（L74-129）的目标函数只优化"我最快几手出完"（min-plays-to-empty），不做顶牌/护家；审查 `plays` 时没有"跟牌必须压住下家/不能放对手走"的约束。更致命的是 `v2.js:88` 的 `eg.score>=2` 窄门 + `endgame.js:120` 的 `totalHands>3` 拒绝，使 3 手以上残局全部退回 tier2；tier2 无 `topNext`（`capabilities.js:29-37`、`ai.js:69-73` 显式忽略），"出小牌让下家过"无任何机制阻止。`EG2=1` 时 `solveEndgame2` 的 `slowestOpponentReply`（L169-189）在对手"压不住即忽略"（L226）也允许放行小牌，且 L257-258 注释明确"阶段 A 实测负收益已从 decide 摘除"——说明它是保留的对照实现而非生产路径。 | endgame.js:6-10,31,74-129,169-189,198-247,257-259；v2.js:77-91；capabilities.js:29-37；ai.js:69-73 |
| ③ 泛指匪夷所思的出牌 | 多入口叠加：v2 生产 `aiTier` 默认 4（`platform/lobby.js:78,82`），`decideWithAxes`→`strengthToTier`（`capabilities.js:63-69`）把 4 传入 v2，`v2.js:124` 原样透传给 `tier2Decide`，而 `ai.js:41-44` 的 tier4 CFG 带 `mcts:true` ⇒ **实际走 MCTS（`ai.js:435-455`）而不是 v2 注释所说的"tier2 启发式"**；MCTS 候选只有 3~5 个（`ai_mcts.js:620-638`），世界采样是均匀 unknownPool（L100-119）而非真实牌力，且 `greedyMove` rollout 的 `pickFastestLead`（L262-274）和 `fastFollow`（L182-206）会把一手拆成最便宜的单牌，可表现为"离谱跟牌/不会顶牌"。另外 `GD_V2_COMPO=1` 时 `pickLead`（`compo.js:106-109`）绕过 tier2 直接返回 `enumeratePlays` 最高分候选，C3 的炸弹扣分是 `score-=8`（L63），残局反而 `score+=n*0.1`（L99）——均可能放大异常。 | lobby.js:78,82；capabilities.js:63-69；v2.js:124；ai.js:41-44,435-455；ai_mcts.js:100-119,182-206,262-274,620-638；compo.js:41-109 |

---

## 1. v2 决策链路（进贡 → 残局 → 常规）

### 1.1 顶层调用点（平台）

| 环节 | 函数 / 文件:行 | 说明 |
|---|---|---|
| AI 出牌调度 | `scheduleAI` → `decideWithAxes(room.engine||'v1', game, seat, p.aiTier??room.aiTier??2, style)` — `platform/ws.js:840-859` | 生产 `aiTier` 默认 **4**（`platform/lobby.js:78,82`），引擎默认 **v1**；v2 需要房间显式设置 `aiEngine='v2'`。 |
| 真人超时托管 | `scheduleAITurn` → `decideWith(...5)` 或 `decideWithAxes(...,5,style)` — `platform/ws.js:689-721` | 按 5 档算建议，与 AI 实际档位不同（需确认是否属于用户观察样本）。 |
| 贡还调度 | `scheduleTribute` → `eng.decideTribute()` → 缺失则 `aiTributeCard` — `platform/ws.js:625-648` | v2 的 `decideTribute` 在 `v2.js:134-139`。 |
| 引擎注册表 | `games/guandan/engines/index.js:18-25`；统一出口 `games/guandan/index.js` | 默认引擎 v1；`DEFAULT_ENGINE=v1`。 |

### 1.2 v2 内部链路（`games/guandan/engines/v2.js`）

统一入口 `decide(game, seat, tier=2, styleKnobs)` — `v2.js:67-130`。逐阶段：

**阶段 A — 进贡/还贡（`v2.js:68-75`）**

1. 条件 `game.phase===PHASE.TRIBUTE && game.tributeTask.from===seat` → `decideTributeFor(game,seat,true)` — `v2.js:70`，实现在 `tribute.js:197-205`（L0 共享）→ 内部 `chooseTributeAction`（`tribute.js:183-188`）→ 进贡返回 null（强制），还贡调 `chooseReturn`（三原则/双模式，`tribute.js:136-180`）。
2. 无策略解 → `aiTributeCard(game,seat)`（`v2.js:73`；`tribute.js:124-131`）交最大牌（红桃级牌除外）。
3. 贡还专用口 `decideTribute(game,seat)` — `v2.js:134-139`，生产 `ws.js` 直接调它。
4. 数据结构：`PHASE` 定义在 `game.js:28-31`，任务推进 `advanceTributeTask` 在 `tribute.js:99-119`，规则校验 `validateTribute` 在 `tribute.js:63-93`。

**阶段 B — 残局短路（`v2.js:77-91`）**

1. 条件 `phase===PHASE.PLAYING && 0<hand.length<=8` — `v2.js:80-82`。
2. `GD_V2_EG2==='1'` 选 `solveEndgame2`，否则 `solveEndgame` — `v2.js:83-86`（调 `endgame.js:74-129` / `259-293`）。异常吞掉走回落（`v2.js:87`）。
3. 采纳闸门：`eg.score>=2` 才 `return {action,cards,reason}` — `v2.js:88-90`。两个求解器都只返回 `action:'play'`（`endgame.js:125,286`），不会主动 pass。
4. 闸门拒绝 → 继续走下方常规出牌（**注意：不会直接 "pass"，也不会标记为顶牌场景**）。

**阶段 C — 常规出牌（`v2.js:93-126`）**

按顺序四道逻辑，命中即返回：

1. **R1 助攻让权**（`v2.js:96-102`，需 `layerOn('role')` 且 `GD_V2_ROLE=1`）：`judgeRole`（`role.js:26-38`） + `shouldPassToPartner`（`role.js:48-69`）→ 直接 `{action:'pass'}`。**这一层会把"本可压队友/对手"的牌改为过，是"不顶牌"的显式开关来源；默认关。**
2. **ML 信念修正**（`v2.js:104-112`，`GD_V2_MLBEL=1`）：先算 tier2 结果 `t2`，再 `mlFollow`（`mlbel.js:61-105`）；A 路把"贵跟牌"降级为便宜同型跟牌，B 路把 tier2 的 pass 升级成 cheapest 跟牌（L89-93）。注意 A 路"降级为便宜牌"在"必须顶牌"的场景下会变成"出小牌让下家过"（与错误②表现一致）。
3. **领出组牌改选**（`v2.js:114-119`，`GD_V2_COMPO=1` 且无 prevInfo）：`enumeratePlays` → `pickLead`（`compo.js:106-109` = `scoreLeads(...)[0]`，打分规则 `compo.js:41-103`）→ 绕过 tier2 直接 play。**此层默认关；开启后 C3（L60-64）会扣炸弹分，C1（L69-71）鼓励甩死牌，残局（L98-99）鼓励多出张。**
4. **回落**（`v2.js:121-125`）：`tier2Decide(game,seat,tier,styleKnobs)`（=`ai.js:402-404`），`tier` 原样透传（2026-12-04 修过硬编码 tier=2 的 bug，见 `v2.js:122-124` 注释）。兜底 `v2.js:128-129` 再调一次 `tier2Decide`。

### 1.3 tier 分派的关键事实（最容易被忽略）

- `ai.js:34-45` 的 `CFG`：tier1 naive / tier2 simple,bombFloor=0.80,bombGuard=true / tier3 decomp,blockAt=3 / **tier4/5 `mcts:true`**。
- `ai.js:415-455` `decideWithCfg`：tier4/5 在 L435-455 先走 MCTS 并直接 `return`，**根本到不了 L491 的"致命漏压"硬规则和 L690-737 的炸弹守卫**。
- 因此 v2 回落"tier2 启发式"这个说法（`v2.js:9,121,125`）只在 `tier<=3` 成立；生产 `aiTier=4` 时真实链路是 `v2 → ai.js decideWithCfg → ai_mcts.js decideMCTS`。
- `v2.js:78` 注释说"与 v1 同阈值"，`ai.js:416-420` 的 v1 残局短路条件是 `cfg.mcts && cfg.endgame`（即 tier4/5），而 v2 是无条件 hand<=8——两引擎残局触发面不同（需确认是否用户样本来源）。

---

## 2. 炸弹决策在哪里？

### 2.1 分布

| 模块 | 文件:行 | 性质 |
|---|---|---|
| 枚举炸弹候选 | `ai.js:92-129`（`enumeratePlays`，含 4 张以上同点 L127-128） | 共用底座（L0 保护） |
| tier2 炸弹打分 | **`ai.js:594-610`** | 核心"该不该炸"判断（启发式）之一 |
| 炸弹守卫（有替代就不用） | **`ai.js:690-700`** | 核心判断之二 |
| 炸弹兜底概率拦截 | **`ai.js:725-737`** | 核心判断之三 |
| 硬规则"致命漏压"里用炸弹 | `ai.js:491-502`（blockAt，tier3/4/5 配 3/4/5；tier2 无） | 只压不拦（对手<=2 才炸） |
| 绝不炸队友 | `ai.js:761-809` `shouldYieldToPartner`（P1 L787-793、P0 L777-785） | 核心判断之四（但调用处可能失效，见 2.3） |
| MCTS 候选排序 | `ai_mcts.js:620-638`（炸弹末位） | 无显式"该不该炸"，靠种子启发式 |
| MCTS payoff | `ai_mcts.js:417-445` | **没有任何炸弹浪费惩罚项** |
| MCTS 历史注释 | `ai_mcts.js:582-585` | `GD_BOMB_TIMING`（炸弹坏时机过滤）已判负收益（45.4%/240 局）删除 |
| v2 领出层 | `compo.js:60-64` | `GD_V2_COMPO=1` 时 C3 对 `bomb/four_kings` 打 -8 分（默认关） |
| v2 ML 层 | `mlbel.js:75,85` | 显式排除炸弹候选，不主动出炸弹 |
| 残局求解器 | `endgame.js:56-68,89-104,213-243` | `minHands` 把炸弹当普通一手（出得多→手数少），**没有炸弹成本** |

### 2.2 tier2 "主动出炸弹"的具体条件（`ai.js:594-610`）

```text
score -= 100                        // 基础出场成本
oppAboutToWin = (对手最少手牌 <= 3)  // L596-600
if (oppAboutToWin)            score += 230   // 必须拦
if (myCards <= 6)             score += 110   // 自己收口
if (isLead && !oppAboutToWin && myCards>8) score -= 120  // 领先且牌多别炸
if (!oppAboutToWin && myCards>8) {           // 低档随性炸的抽样口
  score -= bombFloor*90;
  if (rnd() > bombFloor) score -= 80;        // tier2 bombFloor=0.80 → 20% 概率不额外扣
}
```

配合后续三道闸门（按执行顺序）：

1. `ai.js:690-700` 炸弹守卫：`justified = oppMin2<=3 || hand.length<=6`； unjustified 且跟牌时，把 best 换成最便宜的非炸弹候选（**只在 `cfg.bombGuard=true` 时生效；tier1 无守卫，tier2/3/4/5 有**）。
2. `ai.js:725-737` 兜底拦截：无正当理由时，`rnd()<bombFloor`（tier2=0.80）→ pass，即**仍有 20% 概率放行炸弹**。这是"空放炸弹"最直接的抽样来源。
3. `ai.js:465-467` 一手走完直接赢（`finish` 列表首张），可能是炸弹但不检查理由（合理：能走完就赢）。

**关键判断缺口**：以上 `oppMin`、`oppAboutToWin`、`justified` 都只统计**对手**手牌（`[0,1,2,3].filter(s=>s!==seat && (s+2)%4!==seat)`，见 `ai.js:487-488,596-599,693-694,727-730`），**没有任何一处检查"对家已走完 / 队友已领先且安全"**。唯一的队友保护是 `ai.js:509-513` 调用的 `shouldYieldToPartner`。

### 2.3 队友保护调用失效（高度可疑）

`shouldYieldToPartner(game, seat, playCards=null)` — `ai.js:761-809` 的三条规则中：

- **P0（L777-785）** 用炸弹一把走完时"留炸弹让队友走"——依赖 `playCards.length===myHand`。
- **P1（L787-793）** "绝不炸队友"——依赖 `playsBomb(playCards)`（L769-775），必须传 `playCards`。
- P2（L795-801）、P3（L803-806）只读 game，不依赖入参。

但调用点：
- `ai.js:511` `shouldYieldToPartner(game, seat)` —— **没传第 3 参**（注释说"统一走 shouldYieldToPartner"，但参数丢了）。
- `ai_mcts.js:562` 同样 `shouldYieldToPartner(game, seat)` —— 没传。
- 正确用法仅见 `ai_mcts.js:310`（传 `quick`）、`ai_mcts.js:363`（传 `probe.cards`）。

⇒ 走 tier2 启发式和 MCTS 主入口时，**P0/P1 永不触发**；"队友持最大牌还被炸"只能靠 P2/P3（`oppMin<partnerHand` 才阻拦；队友手牌>5 且对手也多时不拦）。`ai_mcts.js:559-560` 的注释明确写过"必须在对手快走完必压之前判定，否则对手剩≤3 张时会为压对手而炸掉队友的牌（实测 14 次/40 局）"——但当前 call 仍未传牌，历史教训可能已回退。**需确认：这是否就是用户说的"对家已走/没必要抢仍炸"。** 另注意 P2 的判定基于"对手最少手牌 >= 队友手牌"而不是"队友是否持当前最大牌"，与注释口径有偏差。

---

## 3. 残局（≤8 张）顶牌逻辑

### 3.1 `solveEndgame`（`endgame.js:74-129`，生产默认）

- 前提：手牌 1~8（L77）、其余三家都 ≤12（L79）；预算 `GD_EG_NODE_BUDGET||6000`（L81）；候选 `enumeratePlays(hand,level,prevInfo)`（L83，`prevInfo = lastPlay && lastPlaySeat!==seat ? info : null`）。
- 选牌（`endgame.js:89-104`）：对每个候选 `p` 计算 `cost = 1 + minHands(rest, level)`（L96-97），`minHands`（L49-68）**假设"我始终能领出"**枚举全部出牌并递归，取最少手数；同成本时优先出更多张（L99-103）。
- 窄门（`endgame.js:111-120`）：再用 `minHands(hand)` 求总手数，`>ENDGAME_MAX_HANDS(=3, L31)` 就拒绝（L120）→ 返回 null。
- 输出（L123-128）：`{cards:best.cards, action:'play', source:'endgame', score:bestCost}`；**score 是"我出完还需几手"，不含对手/下家因素**。

**违反"顶牌"的逻辑点**：
- 目标函数 `min-plays-to-empty`（文件头 L6-10 明说"只优化自身出清速度——出得快 = 名次高，且不依赖对对手牌的猜测"）**没有顶牌项**：它不区分"出小牌让下家过"和"用大牌顶住下家"，只按自己剩余手数打分。跟牌场景下若一手小牌也是合法候选且能为后续省手数（例如保留大牌形成更大组合），它会被选中。
- 选牌完全无视 `prevInfo` 的威胁程度：虽然 `plays` 按 `prevInfo` 过滤了合法牌（L83），但 cost 计算把"跟这手后对手会怎样"当成常数。文件头 L9 明确"看不到对手手牌，不做乐观/悲观假设"。
- 只有"窄门内（≤3 手）+ `score>=2`（v2.js:88）"才被采纳；否则回落 tier2/MCTS——两条路径都没有"顶下家"机制。

### 3.2 `solveEndgame2`（`endgame.js:259-293`，实验开关 `GD_V2_EG2=1`）

- 深度 4 的双方对抗（`EG2_DEPTH=4`，L152；`duelRec`，L198-247），目标 `value = theirs - mine`（L238），同值优先出多张（L240-243）。
- 对手模型 `slowestOpponentReply`（L169-189）：枚举对手能压的全部牌，取让它自己出完最慢的一手；**若完全压不住 → 返回 null → `duelRec:226` 直接 `continue` 视为"过，对我最有利"**。这正是"对手/下家过掉"的模型——它不会给"用小牌逼下家过"任何惩罚，反而当"对手压不住"时把该分支评为高价值。
- 对手手牌按"已知"作弊下界（L271-272），且 `others` 过滤已出完座位（L262）。
- **生产状态**：`endgame.js:257-258` 明写"阶段 A 实测负收益（bench 28/50 vs 旧版 31/50），已从 decide() 摘除，保留作对照，勿在未重新设计前重新接入"。但 `v2.js:78-86` 仍提供 `GD_V2_EG2=1` 入口（默认 0）。若线上有人设了这个开关，错误处理会被激活。

### 3.3 "出小牌让下家过"违反哪条逻辑？为什么会发生？

它违反的是掼蛋常识/需求文档里的"顶牌护家"——即"下家牌少时必须用能压住的最小牌顶住，不能过/出小牌放他走"。代码里对应的**近似**机制有三条，但都有缺口：

| 应有机制 | 代码位置 | 缺口 |
|---|---|---|
| 致命漏压硬规则 | `ai.js:491-502`（`cfg.blockAt` 且 `oppMinCount<=cfg.blockAt`，有普通牌就压） | **tier2 的 `blockAt=0`（`ai.js:41`），所以 tier2 完全没有这条；tier3=3 才有**。并且 tier4/5 在 L435-455 已 return，根本到不了这里。 |
| 对手快走完不计代价拦 | `ai.js:618-624`（`cfg.endgame`，`oppMin<=2 && !isLead → score+=70`） | 仅 tier3/4/5 有 `endgame:true`（L42-44），**tier2 没有**；tier4/5 走 MCTS 同样是死代码（L527-528 注释承认）。 |
| 顶牌倾向 `topNext` | `capabilities.js:29-37` | **CFG 无此键，`ai.js:69-73` 显式忽略**，风格开关传了也不生效。历史错牌统计已指出"不顶下家 570 次"应新增 `topNext`（`docs/archive/guandan-engine-versions.md:1983,2056`）。 |
| 残局求解器 | `endgame.js:74-129` | 目标函数只算自己手数（L6-10），无"护家/顶下家"约束；窄门拒绝后退化为无顶牌的 tier2/MCTS。 |
| MCTS 必压规则 | `ai_mcts.js:566-573`（`oppMin<=3` 选最便宜能压的） | 只认"对手最少手牌"，不区分上家/下家；`oppMin` 用下家+对家最小值（L552-553），且 `evalPass`（L663-679）独立的收益可能高于任何出牌（L654-656）→ 仍会 pass。 |

**综合原因排序（最可能 → 次可能）**：
1. **机制缺失（主因）**：整条 v2 链路没有任何"顶下家"的目标函数/硬规则；tier2 默认 `blockAt=0`、`endgame=false`，`topNext` 是空占位。残局求解器又只优化自身手数。这不是求解器偶发 bug，而是设计如此（文件头 L6-10 自述）。
2. **档位降级/错配**：生产 `aiTier=4` 使 v2 回落进 MCTS；MCTS 的 `evalPass` 和 cheap rollout 都可能选择过/小牌。
3. **传参错误**：`shouldYieldToPartner` 漏传 `playCards`（§2.3）使"绝不炸队友/留炸弹"失效，与"空放炸弹"直接相关；对"不顶牌"是间接相关（过度让权：`role.js:48-69` 对所有牌型一律过，默认关但实验开时生效）。
4. **求解器目标函数**：`solveEndgame` 的 `minHands` 近似"我始终能领出"（L48,95），跟牌时未建模下家威胁；`solveEndgame2` 的"压不住即忽略"模型（L226）更不可能顶牌。
5. **预算/门控降级**：`GD_EG_NODE_BUDGET` 过小或 `totalHands>3` 使残局解频繁放弃 → 回落到无顶牌逻辑。
6. `GD_V2_MLBEL=1` 开启时，`mlbel.js:95-102` 的"省大牌"降级（把 tier2 的贵跟牌换成便宜同型）在需要顶牌时会直接变成"出小牌"（默认关）。

---

## 4. L0 保护边界与合规改动建议

### 4.1 受保护文件清单（20 项，`games/guandan/L0_CONTRACT.json`）

与本次三类错误直接相关的受保护文件：

| 文件 | 契约级别 | 当前 SHA（实测与契约一致） | 与本任务的关系 |
|---|---|---|---|
| `games/guandan/ai.js` | P-1 | `3a642b08…d0f0` | 炸弹打分/守卫/拦截、tier2 回落、队友让权、硬规则 |
| `games/guandan/endgame.js` | P-1 | `4a9abb58…0ef7e` | 残局求解目标函数与窄门 |
| `games/guandan/ai_mcts.js` | P-1 | `25c7334a…6305a9` | tier4/5 的真实回落路径、候选与 payoff |
| `games/guandan/belief.js` | P-1 | `50a900f1…8371d` | 信念（间接） |
| `games/guandan/engines/v2.js` | P-2 | `fd2f021f…699da4` | v2 入口与门控 |
| `games/guandan/engines/v2/compo.js` | P-2 | `d237a82a…0137` | 领出改选 C1~C4 |
| `games/guandan/engines/v2/role.js` | P-2 | `5ebbf459…d929` | R1 让权 |
| `games/guandan/engines/v2/mlbel.js` | P-2 | `1d3738ee…267f` | ML 跟牌 |
| `games/guandan/engines/v2/featB35.js` | P-2 | `1c12cf89…596` | ML 特征（需与 tools 拷贝同步） |
| `games/guandan/tribute.js` | P-2 | `70c1ecf1…911eb` | 贡还策略 |
| `games/guandan/game.js` / `engines/index.js` / `capabilities.js` / `rules.js` / `identify.js` / `evaluation.js` / `actions.js` / `replay.js` / `engines/v1.js` / `tools/bc_runtime.mjs` | P-2 | 见契约 | 规则/流程/风格/识别底座 |

治理要求（`docs/guandan-l0-governance.md:15-16,21,41-47,322`）：改 P-1/P-2 受保护文件必须事前声明、评估 v1/v2 双向影响、同口径 A/B（≥400 局/配对镜像/空对照）、双端门禁，并**同步更新 `L0_CONTRACT.json` 的 SHA-256**（`node tools/check_contract.mjs` 要 20/20）。新增 L0 模块也要纳入契约。

### 4.2 改动边界建议（合规优先序）

**A. 可落在不受保护的位置（推荐优先）**

1. **`platform/` 层**：`platform/ws.js`（非契约文件）可加"v2 专用后处理/兜底"——但注意它只是调度层，拿不到 `enumeratePlays` 等内核能力，除非经 `games/guandan/index.js`（该文件也非契约，L8 自述"不在保护清单内"）re-export 新模块。具体可做：在 `ws.js:858` 拿到 `mv` 后按局面规则二次校验（如对手≤N 张且 mv.action='pass'/出的是小牌时改选），但这会让"建议"与"实际出牌"分叉（`ws.js:701-717` 有不变量约束），**需确认是否可接受**。
2. **新增独立模块**（如 `games/guandan/engines/v2/tempo.js` / `games/guandan/engines/v2/topguard.js`，或 `platform/v2_guard.js`）：不在 20 项契约内，可自由新增。把"顶牌/炸弹时机"做成**纯函数后处理器**：输入 `(game, seat, mv, tier)`，输出修正后的 mv 或 null。v2.js 只需在 4 个 return 前插入一个调用——但**v2.js 本身受契约保护**，这一行改动仍需走契约更新（见 B）。若把调用点放到 `engines/v2.js` 之外，只能通过注册表/包装器：`engines/index.js`（受契约）或 `games/guandan/index.js`（不受契约，但 `es/index.js` 的 `decideWith` 从前者 re-export，包装需要改前者）。⇒ **完全不改 v2.js 而让新规则生效，需确认可行的挂载点**（可能只能改 `platform/ws.js` 的调用点）。
3. **实验开关/配置**：新增 `GD_V2_*` 开关时按治理 §10.2（`docs/guandan-l0-governance.md:283-322`）在报告登记四项（flag/default/on/owner），并更新 `dsh.experiments.json`——该文件**不在 L0 契约内**。若开关只在**新模块**里读，不动受保护文件，则合约零改动。

**B. 必须落在受保护文件内（无法绕开，需更新契约 sha）**

| 目标 | 必改文件 | 理由 |
|---|---|---|
| 给残局求解器加"顶下家"目标函数 | `games/guandan/endgame.js`（P-1） | `solveEndgame` 的 cost 循环在 L89-104，只有一个文件 |
| 让 tier2 有 `topNext`/顶牌硬规则 | `games/guandan/ai.js`（P-1）+ `games/guandan/capabilities.js`（P-2） | CFG 在 ai.js:34-45，`effectiveCfg` 在 L64-84，旋钮白名单在 capabilities.js:30-37 |
| 修复 `shouldYieldToPartner` 漏传参 | `games/guandan/ai.js:511`（P-1）+ `ai_mcts.js:562`（P-1） | 调用点在受保护文件内 |
| 让 v2 调用新后处理模块 | `games/guandan/engines/v2.js`（P-2） | 决策 return 分散在 L71/74/89/100/110/118/125/129，必须改入口 |
| 给 MCTS 候选加炸弹成本 | `games/guandan/ai_mcts.js`（P-1） | `mctsRank`/`payoff` 只在此文件 |
| 让 COMPO/ROLE/MLBEL 默认行为改变 | `v2.js` + 对应 v2/*.js（均 P-2） | 开关默认值在 `v2.js:28,36`；层逻辑在各模块 |

**C. 建议的最小合规路径（供 Lead 决策，未执行）**

1. 先**复现**：用 `data/style-capture-prod-1210.jsonl` 的 v2 860 条筛出空放炸弹/不顶牌样本，确认是 tier2 路径（tier≤3）还是 MCTS 路径（tier4/5）——这决定了改 `ai.js` 启发式还是 `ai_mcts.js`。
2. 若确认 tier2 路径：优先改 `ai.js:725-737` 的 `bombFloor` 概率拦截（改为确定性判断，如 unjustified 时无条件 pass），并在 `ai.js:491-502` 给 tier2 设 `blockAt`（需 capabilities 白名单同步）——这两处都在 P-1 受保护文件，必须走 A/B + 契约更新。
3. 若确认 MCTS 路径：新增不受保护的 v2 后处理模块，在 `platform/ws.js` 侧做"顶牌/炸弹"最后一道校验（可先以 `GD_*=1` 灰度），验证有效后再考虑下沉到受保护文件。
4. 全程只认 `dsh.experiments.json` 登记的 flag；新增 flag 不要复用已退役的 `GD_BOMB_TIMING`（`dsh.experiments.json:391-418`，75% 负收益已清理）和 `GD_EG_MAX4`（L643-669，中性已退役）。

---

## 5. 实验开关与默认值（与三类错误的相关性）

来源：`games/guandan/engines/v2.js:23-42` 的 `LAYERS`/`layerOn`，各模块内 `process.env` 读取，`dsh.experiments.json` 的 `default`/`status`。

| flag | 默认 | 代码读取位置 | 与三类错误的关系 |
|---|---|---|---|
| `GD_V2_COMPO` | **0（关）**（`v2.js:28` LAYERS.compo=false；`experiments` L115-141 default=0；2026-12-04 由开翻关，注释 L24-27 说 COMPO 稳定负贡献 -8~-9 点） | `v2.js:37,41,115` | 开时领出绕过 tier2（`compo.js:106-109`）；C3 扣炸弹分（L60-64）、残局鼓励多出（L98-99）→ 与①③相关 |
| `GD_V2_ROLE` | **0（关）**（LAYERS.role=false；L142-168 default=0） | `v2.js:37,41,97` | 开时 R1 一律 pass（`role.js:64-68`）→ **与②"不顶牌"直接相关**；默认关 |
| `GD_V2_MLBEL` | **0（关）**（`v2.js:36` 仅 '1' 开；experiments L169-195 default=0） | `v2.js:36,107`；`mlbel.js:62` 双重检查 | 开时 A 路"省大牌"把贵跟牌换便宜牌（`mlbel.js:95-102`）→ **与②相关**；B 路 pass→跟牌（L89-93）→ 与①抢权相关 |
| `GD_V2_MLBEL_PMIN` | **0.3**（experiments L196-223） | `mlbel.js:65` | 阈值越小越容易触发省大牌/抢权 → 与②相关 |
| `GD_V2_ROLE_NARROW` | **0（关）**（experiments L224-250） | `role.js:60-62` | 开时只对单/对让权，重牌型交回正常逻辑 → 缓解②；默认关所以重牌型也过 |
| `GD_V2_EG2` | **0（关）**（`v2.js:83`；experiments L251-278 default=0） | `v2.js:83` | 开时改用 `solveEndgame2`（已判负收益、已从生产摘除，`endgame.js:257-258`）→ **与②直接相关** |
| `GD_V2_C1`~`C4` | **未设=开**（代码 `!=='0'`，`compo.js:44-47`；experiments default=""、on="0" 为消融语义） | `compo.js:44-47` | 仅 COMPO 开时生效；C3 涉炸弹 → 与①③弱相关 |
| `GD_EG_NODE_BUDGET` | **6000**（`endgame.js:81,266`；experiments L448-478） | `endgame.js:81,266` | 调小会使残局解频繁放弃 → 回落到无顶牌逻辑 → 与②相关 |
| `GD_BOMB_TIMING` | **退役/默认关**（experiments L391-418，代码分支已删，`ai_mcts.js:582-585` 仅注释） | — | 历史"炸弹坏时机过滤"45.4%/240 局负收益；**不要复活** |
| `GD_EG_MAX4` | **退役/默认关**（experiments L643-669） | — | 窄门 3→4 中性，已清 |
| `GD_V1_TRIBUTE` | **0（关）**（`v1.js:52`；experiments L110-114） | `v1.js:52` | 进贡策略；v2 无此开关（v2 永远用策略）→ 与本轮三类错误无关 |
| `GD_CAPTURE_STYLE` | **0（关，opt-in）**（`experiments L479-…`；`ws.js:722-729`） | `platform/ws.js:724` | 采集建议样本（含 engine 字段），用于复现；不改行为 |

**需确认**：线上房间实际是否设置了 `GD_V2_*` 或 `aiEngine='v2'`——`dsh.experiments.json` 只是声明注册表，不代表生产 env；`platform/lobby.js:78,83` 默认 `aiEngine='v1'`、`aiTier=4`。若用户观察的牌局其实是 v1（引擎字段未记入 `matches`，见 `docs/ai-optimization-1210.md` §2），则本报告的部分链路 attribution 需要重做。

---

## 6. 证据索引（文件:行）

- v2 决策链：`engines/v2.js:67-130`（入口）、`68-75`（贡还）、`77-91`（残局）、`93-102`（R1）、`104-112`（ML）、`114-119`（COMPO）、`121-129`（回落）
- 贡还：`tribute.js:36-57,63-93,99-119,124-131,136-188,197-205`
- 残局：`endgame.js:6-10,22-36,48-68,74-129,152,169-189,198-247,257-293`
- 炸弹：`ai.js:34-45,64-84,92-129,402-420,465-502,509-513,594-610,690-700,725-737,761-809`
- MCTS：`ai_mcts.js:100-119,182-206,250-290,417-485,501-535,545-573,582-638,644-679`
- 档位/门控：`capabilities.js:29-37,62-69`；`platform/lobby.js:78-88`；`platform/ws.js:625-648,689-721,840-876`
- 契约/开关：`L0_CONTRACT.json` 全文；`dsh.experiments.json:115-141,142-168,169-195,196-223,224-250,251-278,279-389,391-418,448-478,643-669`
- 治理：`docs/guandan-l0-governance.md:15-16,21,41-47,283-322`
- 历史错牌口径：`docs/archive/guandan-engine-versions.md:1983,2051,2056`

（完）
