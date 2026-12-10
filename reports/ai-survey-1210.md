# AI 错牌研究 · 数据可行性摸底（2026-12-10）

> 任务：只读盘点「按引擎 v1 磐石 / v2 谋定 系统性研究 AI 错牌」的数据可行性。
> 约束：全程只读；生产库仅用 `DatabaseSync(..., {readOnly:true})` 查询，未跑任何计算/写入；未改任何代码或数据。
> 数据源：本地 `data/style-capture-prod-1210.jsonl`（2762 行）+ 生产库（339 matches / 34252 match_actions）+ 源码静态阅读。

---

## 结论速览

| 问题 | 结论 |
|---|---|
| Q1 名字↔引擎 | 名字**只按 tier 分组随机取**，代码层面**不隐含 engine**；但本批样本里 tier↔engine 强相关（tier4→v1、tier5→v2），可作**启发式标签，需确认** |
| Q2 roomId 关联 | `room_id` 单独会碰撞（同一房间多局）；**`room_id + seed` 100% 关联**（122/122 局、2762/2762 行）到生产 matches；但 DB **无 engine 字段**，引擎标签只能来自 JSONL 自带 `engine` 字段 |
| Q3 v2 错牌样本 | v2 860 条中 **463 条 `match=false`**（真人没跟建议），占 53.8%；交叉表已给出 |
| Q4 重放判定 | `replay.hands` **是四家完整手牌快照**（2762/2762 均为 4 家）；可重放，但「错牌」判定需自写规则层，`endgame.js` 只提供残局求解器、不能判「不顶牌」 |
| Q5 其它源 | 除 `style-capture-prod-1210.jsonl` 外，**无其它含 engine 字段的对局/日志数据源**；`style_capture.js` 是采集器，名字/配置里有 engine 但不落 DB |

---

## Q1. AI display_name 由什么生成？名字是否隐含引擎信息？

### 生成逻辑（证据）

`platform/lobby.js`：

- **名字池按 tier 分组**（第 20–27 行）：
  ```js
  // 五档 AI，名称按档位分组
  const AI_TIER_NAMES = {
    1: ['愣头青', '初生牛犊', '新丁'],
    2: ['按部就班', '照本宣科', '寻常手'],
    3: ['有板有眼', '渐入佳境', '老练人'],
    4: ['算无遗策', '明察秋毫', '老江湖'],
    5: ['一代宗师', '独孤求败', '神机妙算'],
  };
  ```
- **另有按风格的池**（第 28–32 行 `AI_NAMES`：`aggressive`→猛张飞等 / `conservative`→老谋深算等 / `balanced`→中流砥柱等），但 `fillWithAI()` 实际**只用 `AI_TIER_NAMES`**，未用 `AI_NAMES`。
- **填空命名**（`fillWithAI()`，第 187–204 行）：从 `AI_TIER_NAMES[this.aiTier]` 里随机取一个词，拼上 `(i+1)` 座位号：
  ```js
  const pool = AI_TIER_NAMES[this.aiTier] || AI_TIER_NAMES[2];   // 189
  const name = pool[Math.floor(Math.random() * pool.length)] + (i + 1); // 192
  ```
  座位对象是 `{userId:null, name, isAI:true, style:this.aiStyle, aiTier:this.aiTier, ...}`（第 193–200 行）。**名字里没有任何 engine 成分**。
- **房间引擎是独立字段**：`Room` 构造函数第 78–84 行 `aiEngine='v1'` → `this.engine`（第 83 行）默认 v1；`updateAISettings()` 第 367–369 行可在对局中改 engine；`publicState()` 第 469 行下发 `aiEngine`。`engines/index.js` 第 21 行 `DEFAULT_ENGINE = v1.id`，`platform/server.js:41` `engineDefault` 取 `getEngine()`（即 v1）。

### 名字是否隐含引擎？

- **代码语义：否**。名字只映射 tier（和随机座位号），engine 是房间的独立参数，二者在命名逻辑上无关联。同一个 tier 的 AI 可以用 v1 也可以用 v2。
- **本批样本经验：强相关（需确认，非代码保证）**。按 `room_id + seed` 关联生产库后，122 局的名字模式与 JSONL 的 engine 一致：
  | 引擎 | 局数 | 生产库 AI 名字模式（tier） |
  |---|---|---|
  | v2 | 47 | `照本宣科2/3 + 按部就班4`（tier2，room_1/2）；`独孤求败2/3 + 一代宗师4`（tier5，room_8） |
  | v1 | 75 | `按部就班2 + 寻常手3/4`（tier2，room_2）；`照本宣科2/3 + 寻常手4`（tier2，room_1）；`寻常手3 + 按部就班4`（tier2，room_7）；`老江湖2/算无遗策3/明察秋毫4`（tier4，room_9） |

  即：本样本里 **tier4（老江湖/算无遗策/明察秋毫）全部是 v1，tier5（一代宗师/独孤求败/神机妙算）全部是 v2，tier2 名字则两引擎都出现**。若只看名字中的「词」，tier4 词＝v1、tier5 词＝v2 在本样本成立；tier2 词无法区分（room_1 的「照本宣科」同时出现在 v1、v2 局）。
- **结论**：名字不是引擎标识，仅可作 tier 标识；**不要把名字当 engine 字段使用**。若要对 339 局全库按引擎分类，只能靠「tier4/5 名字经验规则 + 明确标注需确认」，tier2 局无法从名字判定引擎。

---

## Q2. style-capture 的 roomId 能否与 matches.room_id 关联？能否拿到引擎标签？

### 关联键的选择

- `style_capture.js:27` `key = roomId:seat`；`ws.js:725` 传 `roomId: room.id`，`room.id = room_<roomSeq++>`（`lobby.js:79`）。`matches.room_id`（`db.js:30`，`ws.js:913/955`）写的就是 `room.id`。
- **坑**：roomId 不是唯一对局键。生产库 `room_1` 有 225 局、`room_2` 有 56 局……同一房间跨多局复用（见下方 ROOM_DIST）。只用 roomId 会把多局混在一起。
- **正确键 = `room_id + seed`**：`replay.seed`（`style_capture.js:45`，来自 `game.seed`）与 `matches.seed`（`db.js:33`，`ws.js:913`）一致；生产库 `SELECT room_id,seed,count(*) ... HAVING n>1` 为空，说明 `(room_id, seed)` 在全库唯一。

### 生产库只读查询结果

命令形态（生产机，`readOnly:true`）：
```sh
ssh -o ProxyCommand=none -o ConnectTimeout=12 baiyefeng@hcxbaiyefeng \
  "cd ~/Codebase/muse-games && PAIRS_JSON='<本地生成的 room|seed|engine 聚合>' node --input-type=module -e '...DatabaseSync(\"data/muse.db\",{readOnly:true})...'"
```
注意：`matches.seed` 在 DB 里是 **number**，`JSONL.replay.seed` 在文件里也是 number，但直接按字符串 `room|seed` 拼接时双方进制一致；首次误用引号包住 SQL 字符串字面量导致 `no such column` 报过错，已用 String(Number(...)) 归一后通过。

结果：
```
TOTAL_PAIRS 122  TOTAL_ROWS 2762
ROOM_SEED_HIT_PAIRS 122 / 122  (100%)
HIT_ROWS 2762 / 2762          (100%)
DIST {"v2":47,"v1":75}    // 命中局的引擎分布（来自 JSONL 的 engine 字段）
ROOM_DIST(生产全库): room_1=225, room_2=56, room_7=24, room_8=13, room_9=6,
                     room_4=5, room_3=5, room_6=3, room_5=2
```
- 5 个 JSONL 房间 `room_1/2/7/8/9` 全部在生产库存在；`room_2`、`room_1`、`room_8` 同时包含 v1 与 v2 的局，说明**引擎是在房间内动态切换的**（`updateAISettings` 对局中可改 engine，`lobby.js:367-369`）。
- 例：`room_2|40294491` → matches.id=214, started_at=2026-12-06T14:22:44.645Z, round_no=1, engine=v2；`room_9|870733602` → id=339, engine=v1。

### 能否拿到对局引擎标签？

- **从 DB：不能**。`PRAGMA table_info(matches)` = `id,game,room_id,started_at,ended_at,seed,level_start,result,round_no,tribute`（无 engine）；`match_players` = `id,match_id,seat,user_id,ai_style,display_name,is_winner,finish_rank,ai_tier`（无 engine）。`suspended_rooms.snapshot` 里**有** `engine`（`platform/suspend.js:40`），但那是封盘房快照、不是历史 matches。
- **从 JSONL：能**。每条自带 `engine: v1/v2`（`style_capture.js:40`，取自 `ws.js:726` 的 `room.engine`）。 distrib：v1=1902 条 / v2=860 条。
- 所以正确流程：以 `(room_id, seed)` 关联到 matches 拿到 seed/result/actions，**引擎标签直接取 JSONL 的 `engine` 字段**，不要从 DB 找。若只有 matches 没有 JSONL，则引擎标签缺失（名字只能启发，见 Q1）。

---

## Q3. v2（860 条）建议与真人不一致统计

### 判定口径

`style_capture.js:73-76`（与本地重算逐条核对，**0 分歧**）：
```js
const match = snap.suggestedAction === action
  ? (action === 'pass' ? true : humanCards.sort() 等于 suggCards.sort())
  : false;
```
即 `match=false` = 真人没跟 AI 建议。本地用 Python/Node 重算与文件内 `match` 字段比对，`FORMULA_VS_FIELD_DISAGREE = 0`。

### 数字

```
v2 总数 860：match=true 397，match=false 463（53.8%）
v1 总数 1902：match=true 854，match=false 1048（55.1%）
全样本 2762：match=true 1251，match=false 1511
```

### suggestedAction × humanAction 交叉表（v2，860 条）

| suggestedAction \ humanAction | play | pass | 合计 |
|---|---:|---:|---:|
| **play** | 407 | 168 | 575 |
| **pass** | 35  | 250 | 285 |
| **合计** | 442 | 418 | 860 |

其中**不一致（match=false）分布**：

| 类别 | 条数 | 占 v2 不一致 |
|---|---:|---:|
| suggested=play, human=pass（AI 建议出牌，真人选择过） | 168 | 36.3% |
| suggested=play, human=play 但牌不同 | 260 | 56.2% |
| suggested=pass, human=play（AI 建议过，真人出牌） | 35 | 7.6% |
| **合计** | **463** | 100% |

`pass→pass` 永远 match=true（250 条全一致）。

全样本（2762 条）交叉表供对照：

| suggestedAction \ humanAction | play | pass | 合计 |
|---|---:|---:|---:|
| play | 1288 | 549 | 1837 |
| pass | 147  | 778 | 925 |
| 合计 | 1435 | 1327 | 2762 |

复现命令（本地）：
```sh
cd /root/workspace/MUSE/guandan/muse-games
node --input-type=module -e 'import{readFileSync}from"node:fs";
const rows=readFileSync("data/style-capture-prod-1210.jsonl","utf8").trim().split("\n").map(JSON.parse);
const v2=rows.filter(r=>r.engine==="v2"); const c={},cm={};
for(const r of v2){const k=`${r.suggestedAction}→${r.humanAction}`;c[k]=(c[k]||0)+1;if(r.match===false)cm[k]=(cm[k]||0)+1;}
console.log(c,cm);'
```

> 注意语义：这批样本是「真人没跟 AI 建议」，**不是 AI 自己下错**。是否是 AI 错牌，需用 Q4 的重放+规则判定来区分「真人选择不同」与「AI 建议本身有误」。

---

## Q4. replay.hands 是否四家完整手牌？能否重放判定「空放炸弹 / 残局不顶牌」？

### 快照完整性

`style_capture.js:43-53`（`captureSuggestion` 内）：
```js
replay: {
  seed: game?.seed ?? null,
  level: game?.level ?? null,
  step, seat,
  hands: (game?.hands || []).map((h) => (h || []).map(cardId)),   // 48 行：四家手牌
  lastPlay: game?.lastPlay ? { cards, info, seat } : null,
  lastPlaySeat: game?.lastPlaySeat ?? null,
}
```
本地逐行校验（2762 条）：
```
fourHands = 2762 / 2762（全部 4 家）
humanCards ⊆ 本家手牌 = 2762 / 2762
suggestedCards ⊆ 本家手牌 = 2762 / 2762
withLastPlay = 2173，withLastPlaySeat = 2173（其余 589 条为领出局面）
常见手牌形状：4×27、27/27/21/21、25×4 等，与掼蛋 4×27 发牌一致。
```
结论：**是四家完整手牌快照**（本样本 100%）。注意这是「决策时刻」的手牌，不是开局手牌；每条 sample 的 `step`（= `game.history.length`）标记决策时点。

### 可重放性

- 有 `seed + level + step + seat + hands + lastPlay`，足以用 `tools/style_scan.mjs:51-72` 的模式离线重建：
  ```js
  const rp = sample.replay;
  const g = createGame({ seed: rp.seed, level: rp.level, dealerSeat: 0, players });
  g.hands = rp.hands.map(h => h.map(parseCardId));   // 覆盖为快照手牌
  g.lastPlay = rp.lastPlay; g.lastPlaySeat = rp.lastPlaySeat;
  setRng(seededRng((g.seed || 1) + rp.seat * 7919)); // v1 需固定随机源
  decideWith(sample.engine, g, rp.seat, 5);          // 或 decide(g, seat, tier)
  ```
- `games/guandan/replay.js` 的 `ReplayCursor` 只适用于「从 createGame + match_actions 全量回放」（`createReplay({seed,level,dealerSeat,players})` + `apply(action)`），**不直接吃 style-capture 快照**；但它提供 `isBombInfo(info)`（`actions.js:52`）、`isLead` 判定等可复用工具。
- 生产 `match_actions.payload` 含 `{cards, info:{type,power,size,label,bombLevel}, from, to, seats}`，与 `(room_id,seed)` 关联后可拿到本局真实出牌序列，用于「AI 建议 vs 实际发生」对照。

### 「空放炸弹」判定可行性

- **部分可行**。四家手牌已知 ⇒ 可判定：
  - 对家是否已走完（`hands[(seat+2)%4].length===0`）；
  - 本家是否手牌很少、可一把出完（`hand.length` 小）；
  - 建议牌是否炸弹：`identify(suggestedCards)` 得 `info.type ∈ {bomb, four_kings, straight_flush}` 或 `isBombInfo(info)`（`actions.js:52-54`）。
- 但「己方稳赢」需要残局求解 / 对手手牌已知：本快照恰好有四家手牌（比 v1 实战的信念采样信息更多），可以用 `solveEndgame(game, seat, level)`（`endgame.js:74-155`，要求己方 ≤8 且其他家 ≤12）求最优，判断建议炸弹是否非必要。
- 本样本规模：v2 中满足残局门槛（己方≤8 且其他≤12）的有 **133 条**；v2 建议牌含 4 张同点（粗炸弹候选）121 条、真人出牌含炸弹 31 条；v1 建议含炸弹候选 350 条。
- 注意：`lastPlay.info.bombLevel` 等字段可直接用，不必重新识别上一手；`v2.js:8` 注释明确 v2 在残局会走 `endgame.js` 短路。

### 「残局不顶牌」判定可行性

- **部分可行**。四家手牌已知 ⇒ 可判定「手上有更大牌却出小牌」：用 `enumeratePlays(hand, level, prevInfo)`（`ai.js` 导出）枚举所有合法出牌，按 `cardValue/rules.js` 或 `canBeat`（`identify.js`）比较。
- `endgame.js:74` 的 `solveEndgame` 门槛（己方≤8、其他≤12）正是题目「手牌≤8」的残局条件，可直接复用求最优解；但 `solveEndgame` 本身**只返回最优动作，不返回「 Top-N 替代」**，需要自己枚举+排序才能标记「有更大牌却出小」。
- `endgame.js:259` 的 `solveEndgame2` 已标注「阶段 A 实测负收益，已从 decide() 摘除」，只适合做对照。

### 所需代码模块清单

| 用途 | 模块 | 关键入口/行号 |
|---|---|---|
| 重建局面 | `games/guandan/game.js` | `createGame` (44)、`makeRng` (8) |
| 解析牌 id → 牌对象 | `tools/v4_case_stat.mjs:41-46` 的 `parseCardId`（可复用模式）；`style_scan.mjs:51-56` | — |
| 固定 v1 随机源 | `games/guandan/ai.js` | `setRng` |
| 按引擎重放建议 | `games/guandan/engines/index.js` | `decideWith` (45)、`decideWithAxes` (57) |
| 合法出牌枚举 | `games/guandan/ai.js` | `enumeratePlays` |
| 牌型识别/压牌比较 | `games/guandan/identify.js`、`rules.js` | `identify`, `canBeat`, `cardValue` (rules.js:42) |
| 炸弹识别 | `games/guandan/actions.js` | `isBombInfo` (52) |
| 残局求解 | `games/guandan/endgame.js` | `solveEndgame` (74)；`solveEndgame2` (259，对照) |
| 动作序列回放（可选） | `games/guandan/replay.js` | `ReplayCursor` (29)、`createReplay` (13) |
| 现成统计范式 | `tools/v4_case_stat.mjs`、`tools/style_scan.mjs` | 已用同类样本做「重复犯错」统计 |

**判定边界**：本数据能判「建议是否合法/是否炸弹/是否有更优替代」，但判「AI 错牌」还需定义「错」的基准（例如以 `solveEndgame` 最优解或同引擎同种子重放多数投票为准），且必须固定 v1 的 RNG（`Math.random` 默认不可复现，见 `check_platform_style.mjs:562` 注释）。这是研究设计问题，不是数据缺失。

---

## Q5. 其它能区分引擎的数据源（grep 结果）

### 已检查的文件/目录
`data/*.jsonl`（9 个）、`reports/`、`logs/`、`tools/`、`platform/style_capture.js`、`dsh.experiments.json`、`dsh.cluster.json`、`docs/`。

### 结果

1. **含 engine 字段的对局数据：仅 `data/style-capture-prod-1210.jsonl` 一处**。`grep -rnE '"engine"|engine:' data reports docs *.json` 只命中该 jsonl 每行开头的 `"engine":"v1"|"v2"`。其它 jsonl 首行结构里均无 engine：
   - `pairs_t5.jsonl`：`{gameId,seed,step,seat,level,nCand,labelMode,cands:[...]}`，无 engine；
   - `selfplay_bc_10k.jsonl` / `selfplay_dagger.jsonl` / `selfplay_mixed.jsonl` / `selfplay_t3.jsonl` / `selfplay_t5.jsonl` / `selfplay_bline_5k.jsonl` / `selfplay_bline_pilot.jsonl`：`{gameId,seed,step,seat,tier,level,hand,prevPlay,opponentsHands,played,result,action}`，无 engine；生成工具按脚本参数指定引擎（如 `tools/cluster.mjs:61` `ENGINE=arg('engine','v1')`、`tools/ab_collide.mjs:22`、`tools/bc_runtime.mjs`），属于**离线自对打数据，非生产真人局**。
   - `data/replay-1205.json`：旧回放快照，`tools/v4_case_stat.mjs:4-5` 明确说它「无真人选择、回答不了 v4 前提」。
2. **`platform/style_capture.js`**：采集器本身**不落 engine 到 DB**，只把 `room.engine`（`ws.js:726`）写进 JSONL 的 `engine` 字段（第 40 行）。默认关闭（`GD_CAPTURE_STYLE!=='1'` 全 no-op，第 23 行），输出文件默认 `/tmp/style-capture.jsonl`（第 24 行）。所以历史上是否还有其它 `style-capture*.jsonl` 需确认——本工作区只有 `style-capture-prod-1210.jsonl` 这一份（注：`tools/v4_case_stat.mjs:8,18` 提到 `data-samples/style-capture-20261207.jsonl`，该目录在当前 checkout **不存在**，应是其它环境/归档）。
3. **DB/schema**：无 engine 列（见 Q2）；`suspended_rooms.snapshot` 有 `engine`（`platform/suspend.js:40`）但只覆盖封盘房，历史 matches 无。
4. **logs/**：全是训练/对打日志（bc_train、dagger_collect、fairbench、mlp 等），无生产真人局的 engine 标记（grep 无命中）。
5. **reports/**：仅 `P1-switch-prune.md`，与引擎切换/剪枝有关，但不含样本级 engine 标签。
6. **工具侧 engine 标识（非数据源，但可生成）**：`tools/engine_run.mjs`、`tools/cluster.mjs`、`tools/ab_collide.mjs`、`tools/ab_seedtier.mjs`、`tools/arena_core.mjs`、`tools/check_style_axes.mjs` 都接受 `--engine v1|v2` 做离线 A/B；这些是**再造数据**的入口，不是现成生产数据。

### 一句话

**能区分引擎的现成数据只有 `style-capture-prod-1210.jsonl` 的 `engine` 字段**；生产 DB 与名字都不能可靠给出引擎标签（名字仅在 tier4/5 经验相关，需确认）。

---

## 建议下一步（供 Lead 决策）

1. 错牌研究主样本锁定 `style-capture-prod-1210.jsonl` 的 v2 463 条（或 v1 1048 条，二者档位语义不同不可混算，见 `tools/v4_case_stat.mjs:9`）。
2. 以 `(room_id, seed)` 关联生产 matches 补 `result`/`match_actions`，但引擎标签仍以 JSONL 为准。
3. 判定「错牌」前先固定 v1 RNG 并定义基准（多数投票 / endgame 最优 / 规则硬错误）；`solveEndgame` 只覆盖 133 条残局候选，全量需规则层。
4. 若要对 339 局全库按引擎分类，需要先补采集：在 matches 表加 engine 列（本任务禁止改动，仅建议），否则 tier2 局无法判定引擎。

---

## 附：关键命令与行号索引

- 引擎注册：`games/guandan/engines/index.js:19-25,45-66`；v1 名 `engines/v1.js:9-18`；v2 名 `engines/v2.js:48-58`。
- 名字池/命名：`platform/lobby.js:20-32,78-84,187-204,367-369,469`。
- 建议生成/采集：`platform/ws.js:713-730`（`decideWith(room.engine...)`）、`platform/ws.js:858`（AI 行动）、`platform/style_capture.js:31-58,64-88`。
- DB schema：`platform/db.js:27-60,127-142`；落库：`platform/ws.js:906-931,933-980`。
- 重放：`games/guandan/replay.js:13-17,29-108`；残局：`games/guandan/endgame.js:74-155,259-280`；炸弹：`games/guandan/actions.js:52-54`；枚举：`games/guandan/ai.js`（`enumeratePlays` 导出）。
- 生产只读查询模板见 Q2；本地统计命令见 Q3。
