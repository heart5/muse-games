# L0 契约解耦影响清单（门禁只锁底座）——只读分析

- 日期：2026-12-10；角色：只读分析子代理；任务来源：Lead「把引擎文件从 L0 契约放出来、门禁只锁底座」改动清单。
- 范围：`L0_CONTRACT.json` 20 项、门禁工具链、`dsh.experiments.json`/`dsh.cluster.json`、docs、package.json、deploy.sh、双端同步、测试。
- 约束：全程只读，未改任何代码/契约/文档/生产数据；不确定处标「**需确认**」，不猜值。
- 治理背景：`docs/guandan-l0-governance.md`、`docs/guanlan-01-charter.md`、`docs/L1-HANDOFF.md`；本轮用户诉求原文见 `docs/ai-optimization-1210.md:76`（「L0 契约混装了两个引擎的核心文件……门禁应只锁基础设施」）。阶段一分两阶段、ai.js 整项先移出的裁决见 `:50,57`。

> 更新说明（2026-12-10 20:3x）：Lead 已在 `docs/ai-optimization-1210.md:46,50-59` 收录本报告结论，并裁决「阶段一整项移出 ai.js、阶段二再拆」（`:57`）。本报告 §1「需确认①」据此按「整项移出」定稿；§8 保留阶段二拆分风险提示。

---

## 0. 一句话结论

1. `check_contract.mjs` **完全数据驱动**：20/20 是 `Object.entries(contract.files)` 遍历出来的动态行数，不是硬编码；改契约项数**无需改工具**，只需改 `L0_CONTRACT.json` 的 `files` 与文档里写死的「20/20」字样。
2. 真正硬编码了「20」的有 2 处：`scripts/generate_retirement_candidates.mjs:125` 的完成判据文案、`docs/guandan-l0-governance.md:21` 等文档；工具链本体只有 `check_l0_modules.mjs:40` 把 identify `67/67` 写死。
3. 20 项契约里 **10 项属纯底座 / 工具、10 项属引擎**（v1 专属 3 项 + v2 专属 6 项 + 混合 1 项）；`tribute.js` 判为**纯底座**（P1 上移的共享策略，v1/v2 都走它）。
4. `dsh.experiments.json` 的 23 条 `owner` 中 **13 条指向引擎文件**，迁移后需改路径；`check_experiments.mjs` 的 `AUTHORITATIVE_FLAGS` 是**开关名**清单（GD_*），与文件路径无关，**不受影响**（除非新增 `GD_V2_TEMPO`/`GD_V2_TOPGUARD` 才要加）。
5. 双端同步的唯一硬约束是 `docs/L1-HANDOFF.md:90-101` 的 `commit-tree` 成对提交：两端 `TREE`/`BASE`/日期/说明/作者逐字相同 → 同 hash；改结构后仍照做，只是 TREE 内容变了。
6. **没有任何 `*.test.js` 直接 import 引擎文件**（3 个 test 文件均只 import `identify/rules/auth/db/ws`），目录重组不涉及测试路径改写。

---

## 1. 契约清单：20 项分类与去留

证据：`games/guandan/L0_CONTRACT.json:5-110`（`files` 字典 20 项，逐项 `level`/`role`/`sha256`）。分类依据：治理矩阵 `docs/guandan-l0-governance.md:15-19`、解耦判定 `reports/decoupling-depgraph-1210.md:122-132`、用户口径 `docs/ai-optimization-1210.md:76`、Lead 阶段一裁决 `:50,57`。

| # | 契约路径 (文件:行) | 现级别 | 性质分类 | 判定依据 | 门禁只锁底座后 |
|---|---|---|---|---|---|
| 1 | `games/guandan/ai_mcts.js` (`L0_CONTRACT.json:6-11`) | P-1 | **v1 引擎（搜索核心）** | 治理 `:15` 标「v1 搜索核心」；仅 v1 路径调用（`reports/decoupling-depgraph-1210.md:128`）；`ai.js:12` import | **移出** |
| 2 | `games/guandan/ai.js` (`L0_CONTRACT.json:12-16`) | P-1 | **v1 引擎（决策总入口，含客观能力，需拆分）** | 治理 `:16` 标「v1/v2 共用决策底座」，但 `reports/decoupling-depgraph-1210.md:126` 判定「混合需拆分」：含 `CFG:34-45`/`decide:402`/`shouldYieldToPartner:761` 等 v1 决策逻辑；v2 借的是 `enumeratePlays:92`/`estimateHands:221` | **阶段一整项移出**（Lead 裁决 `docs/ai-optimization-1210.md:57`），阶段二再拆 |
| 3 | `games/guandan/belief.js` (`L0_CONTRACT.json:17-21`) | P-1 | **底座候选（有条件）** | `reports/decoupling-depgraph-1210.md:129`：概率事实推断、无 v1 偏好；但当前仅 v1 使用，契约标「v1/v2 共用」与事实不符 | **保留（标注需修正角色口径）** |
| 4 | `games/guandan/endgame.js` (`L0_CONTRACT.json:22-27`) | P-1 | **底座候选（共享残局求解）** | `reports/decoupling-depgraph-1210.md:127`：目标函数纯事实（min-plays-to-empty），v1 自用、v2 借用 | **保留（首轮）** |
| 5 | `games/guandan/evaluation.js` (`L0_CONTRACT.json:28-32`) | P-2 | **纯底座（唯一牌力出口）** | 治理 `:41` 铁律 12；`reports/decoupling-depgraph-1210.md:131` | 保留 |
| 6 | `games/guandan/rules.js` (`L0_CONTRACT.json:33-37`) | P-2 | **纯底座（规则识别）** | `reports/decoupling-depgraph-1210.md:131` | 保留 |
| 7 | `games/guandan/identify.js` (`L0_CONTRACT.json:38-43`) | P-2 | **纯底座（牌型识别）** | 同上 | 保留 |
| 8 | `games/guandan/engines/v2/featB35.js` (`L0_CONTRACT.json:44-48`) | P-2 | **v2 引擎（特征牌力）** | `docs/ai-optimization-1210.md:70` 明确列为 v2 相关 5 项之一；`reports/decoupling-depgraph-1210.md:130` v2 专属 | **移出** |
| 9 | `games/guandan/engines/v2.js` (`L0_CONTRACT.json:49-53`) | P-2 | **v2 引擎（入口）** | 治理 `:17`；`docs/ai-optimization-1210.md:70` | **移出** |
| 10 | `games/guandan/engines/v2/compo.js` (`L0_CONTRACT.json:54-59`) | P-2 | **v2 引擎（组牌层）** | 同上 | **移出** |
| 11 | `games/guandan/engines/v2/role.js` (`L0_CONTRACT.json:60-64`) | P-2 | **v2 引擎（角色层）** | 同上 | **移出** |
| 12 | `games/guandan/engines/v2/mlbel.js` (`L0_CONTRACT.json:65-69`) | P-2 | **v2 引擎（ML 信念层）** | 同上 | **移出** |
| 13 | `tools/bc_runtime.mjs` (`L0_CONTRACT.json:70-74`) | P-2 | **工具** | `role` = 「BC 推理运行时」；治理 `:17` 列 P-2 共享 | **保留（若「底座含共享工具」）或移出（若门禁只锁 games/ 底座）** — **需确认** |
| 14 | `games/guandan/actions.js` (`L0_CONTRACT.json:75-79`) | P-2 | **纯底座（动作语义）** | `reports/decoupling-depgraph-1210.md:131` | 保留 |
| 15 | `games/guandan/replay.js` (`L0_CONTRACT.json:80-84`) | P-2 | **纯底座（回放状态机）** | 同上 | 保留 |
| 16 | `games/guandan/capabilities.js` (`L0_CONTRACT.json:85-89`) | P-2 | **纯底座（能力/风格 schema）** | 同上 | 保留 |
| 17 | `games/guandan/engines/index.js` (`L0_CONTRACT.json:90-94`) | P-2 | **底座出口（引擎注册表）** | `reports/decoupling-depgraph-1210.md:132`：统一 re-export、无策略 | **保留**（若注册表留原位） |
| 18 | `games/guandan/game.js` (`L0_CONTRACT.json:95-99`) | P-2 | **纯底座（对局状态机）** | `reports/decoupling-depgraph-1210.md:131` | 保留 |
| 19 | `games/guandan/engines/v1.js` (`L0_CONTRACT.json:100-104`) | P-2 | **v1 引擎（facade）** | 治理 `:17` 列 P-2；`engines/v1.js:1-7` 转调 v1 核心 | **移出** |
| 20 | `games/guandan/tribute.js` (`L0_CONTRACT.json:105-109`) | P-2 | **纯底座（共享贡还策略）** | `role` = 「L0 共享贡还策略（P1 阶段 2 从 v2/trib.js 上移，v1/v2 共用）」；`tribute.js:1-13` 明言「唯一逻辑来源」「上移为 L0」；`v1.js:7,52` 与 `v2.js:17,70,135` 均转调它 | **保留（判底座）** |

**汇总（按 Lead 阶段一裁决 `docs/ai-optimization-1210.md:57` 定稿）**
- 保留（底座/工具，12 项）：`belief.js`(3)、`endgame.js`(4)、`evaluation.js`(5)、`rules.js`(6)、`identify.js`(7)、`bc_runtime.mjs`(13)、`actions.js`(14)、`replay.js`(15)、`capabilities.js`(16)、`engines/index.js`(17)、`game.js`(18)、`tribute.js`(20)。
- 移出（引擎，8 项）：v1 专属 3 项 `ai_mcts.js`(1)/`ai.js`(2)/`engines/v1.js`(19)；v2 专属 5 项 `featB35.js`(8)/`v2.js`(9)/`compo.js`(10)/`role.js`(11)/`mlbel.js`(12)。
- 计数核对：12 保留 + 8 移出 = 20。契约改后 `check_contract.mjs` 自动输出 12/12。阶段二若把 `ai.js` 拆为 core/candidate（客观函数留底座）+ v1/decision（移出），则保留 +1、移出 -1 → 13/7（**阶段二再定**）。

> **tribute.js 归属结论：底座。** 理由是「P1 阶段从 v2/trib.js 上移的共享策略」不是 v2 专属——上移后 `v1.js:7,52`、`v2.js:17,70,135`、`game.js:5,182`、线上 `ws.js`、离线 `arena_core.mjs:8,65` 全走同一入口（`tribute.js:1-5`），符合「唯一逻辑来源 + 全局转调」的 P-2 底座定义（`docs/guandan-l0-governance.md:17`）。**门禁只锁底座后应保留**。

**需确认**：① 阶段二 `ai.js` 拆分后客观函数模块的具体路径（本报告不预设）；② `bc_runtime.mjs` 属工具、是否仍纳入「底座门禁」（Lead `:57` 已暂列保留）；③ `belief.js`/`endgame.js` 角色口径是否随迁移改写（`reports/decoupling-depgraph-1210.md:129` 指出 belief 契约标「v1/v2 共用」但代码仅 v1 使用）。

---

## 2. 门禁工具引用与改法

### 2.1 `tools/check_contract.mjs`（20/20 怎么算、要不要改）
- 契约路径硬编码：`tools/check_contract.mjs:18` 读 `games/guandan/L0_CONTRACT.json`（固定路径，根目录由 `:13` 的 `import.meta.url` 推导）。
- **20/20 是动态算出的**：`:25` `Object.entries(contract.files || {})` 遍历所有契约项，`:40-48` 用 `rows.length`（= `files` 项数）输出 `契约一致：N/N`；源码中**无任何硬编码的 20**。
- **改契约项数无需改本工具**：只增删 `L0_CONTRACT.json` 的 `files` 项即可，输出自动变成 `12/12` 或 `8/8`；退出码逻辑（`:50`）不变。
- 注意：移出引擎文件后若被删/改名而契约仍留旧路径 → `:28` 读到缺失、`actual=null` → FAIL。所以路径与 SHA 必须同步改。
- 唯一需人工同步的是**文档里的「20/20」字样**（见 §3）。

### 2.2 `tools/check_l0_modules.mjs`（16/16 检查哪些）
- **16/16 是动态算出的**：`:19-20` `const checks=[]; ck()` 每次调用 push 一项，`:63` 输出 `checks.length/checks.length`；源码 `ck(` 恰好 16 次（实测 `grep -c` = 16）。**无硬编码 16**。
- 16 项内容（`:22-59`）：① actions.js 纯函数 7 项（`:23-34`）；② identify.test.js 子进程 1 项（`:38-40`）；③ P2 能力契约 4 项（`:43-53`）；④ 模块可读 2 项（`:56-59`，actions.js/replay.js）。
- **硬编码的是 identify 数量**：`:40` `ck('identify.test.js 67/67', ... Number(pass[1]) === 67)`，注释 `:36-37` 记「58→64→67」。移出引擎文件不影响 identify（属底座），**此项不用改**；只有当 identify 测试数变化才改。
- 直接 import 的底座文件：`:13` actions.js、`:14` evaluation.js、`:15` capabilities.js、`:52` engines/index.js、`:56` actions.js/replay.js — 全是保留项，目录重组后路径若不变则不用改。
- 结论：把引擎文件移出契约，**本工具无需改**（除非 `engines/index.js` 迁移，则 `:52` 路径要跟改）。

### 2.3 其余工具
| 工具 | 怎么读契约/文件 | 硬编码路径（文件:行） | 移出引擎后改法 |
|---|---|---|---|
| `tools/check_determinism.mjs` | 不读契约；直接 import 引擎决策入口 | `:26` `game.js`、`:27` `../games/guandan/ai.js`、`:28` `./eval_core.mjs` | **需改**：`:27` 若 `ai.js` 迁出/拆分，改指向新 v1 决策模块；底座 `game.js` 不动 |
| `tools/check_experiments.mjs` | 读 `dsh.experiments.json`（`:33`），扫 `games/`+`platform/`（`:99-103`）的生产源码查 retired flag 残留 | 权威 flag 名单 `AUTHORITATIVE_FLAGS`（`:42-49`）= **GD_* 开关名，不是文件路径** | **路径本身不用改**（owner 字段不在校验逻辑里）；仅新增实验开关时才往 `:42-49` 加名。owner 路径改写不影响本工具 |
| `tools/baseline.mjs` | 读 `docs/baseline.json`（`:62`），调集群跑分；失败兜底 hash 时对核心源码做内容 hash | `:53` `['games/guandan/evaluation.js','games/guandan/ai.js','tools/arena_core.mjs','tools/cluster.mjs']` | **需改**：`:53` 的 `ai.js` 若迁出，改新路径（或移出兜底列表）；集群入口 `:36` `/root/workspace/dsh-cluster/bin/cluster.mjs` 不变 |
| `tools/arena_core.mjs` | 跑分核心；直接 import 引擎 | `:4` game.js、`:5` `../games/guandan/ai.js`、`:6` `../games/guandan/engines/index.js`、`:8` `aiTributeCard` from game.js | **需改**：`:5` `ai.js` 路径；`:6` 注册表若迁移则改；`:84,89` 调 `decide`/`decideWith` 不变（注册表 API 稳定） |
| `tools/worker.mjs` | 集群 worker；动态 import | `:27` `../games/guandan/ai.js`（取 CFG）、`:32` `./arena_core.mjs` | **需改**：`:27` `ai.js` 路径（若迁出/拆分）；`:32` 不变 |
| `tools/bump-assets.sh` | 只改 `public/index.html` 版本号（`:16,23,33`） | 仅 `public/index.html` | **无需改**（与引擎文件路径无关，可略） |

### 2b. 门禁工具里对引擎路径的直接引用（grep 证据）
- `check_determinism.mjs:27` → `../games/guandan/ai.js`
- `worker.mjs:27` → `../games/guandan/ai.js`
- `arena_core.mjs:5` → `../games/guandan/ai.js`；`:6` → `../games/guandan/engines/index.js`
- `baseline.mjs:53` → `games/guandan/ai.js`（hash 兜底列表）
- `check_l0_modules.mjs:52,56` → `engines/index.js`、`actions.js`、`replay.js`（全底座，不受影响）
- 全仓 `tools/*.mjs` 里 import `ai.js` 的还有 30+ 处（详见 §7 与 `reports/decoupling-depgraph-1210.md:182`），但**属于研究/训练工具，不是门禁**；若 `ai.js` 真迁移，这些都要跟改路径（**范围需确认**）。`ai_mcts.js`/`endgame.js` 在工具侧的直接 import：`tools/eg_worker.mjs:41`、`tools/_eg2_bench.mjs:6`、`tools/endgame_bench.mjs:6`（endgame）、根 `v3.mjs:3`（ai_mcts）——非门禁工具，但迁移时需同步。

---

## 3. 其它硬编码引用（需同步修改的点）

### 3.1 `dsh.cluster.json`（bundle/bundleFiles）
- 顶层 `bundle: []` / `bundleFiles: []`（`dsh.cluster.json:8-9`）为空；每个 task 的 `bundle` 多为 `"games/guandan"` 整目录或空（如 `:127-128`、`:209-210`、`:285-286`），`bundleFiles` 列工具与数据（`:63-79`、`:147-162`、`:213-228`、`:306-321`）。
- **关键**：集群通过 `bundle: ["games/guandan","tools"]` 整目录同步（`dsh.cluster.json:127-130,209-212,285-288`，含 games/guandan 与 tools 两个顶层目录；`:8-9` 的顶层 `bundle`/`bundleFiles` 为空），**不按单个引擎文件列举**，所以把引擎文件在 `games/guandan/` 内部挪目录/从契约移出，**不需要改 dsh.cluster.json 的 bundle 列表**；只要文件仍在 `games/guandan/` 下即可。若把引擎移出 `games/guandan/` 到新顶层目录，则需改这些 `bundle` 项（**需确认目标目录**）。
- 本文件是生成物：`dsh.cluster.json:6` generator = `scripts/generate_cluster_config.mjs`；`:125-133` 该生成器把 10+ 工具硬编码进 `bundleFiles`。若新增/移动工具文件，改生成器而非直接改 JSON。

### 3.2 docs（写死的「20/20」计数与文件路径）
需同步改计数的点：
- `docs/guandan-l0-governance.md:21`（「契约现覆盖 20 个文件……双端须 20/20」）、`:65`（R5 契约 19/19，历史记录可保留）、`:69`、`:125`、`:274`。
- `docs/L1-HANDOFF.md:4`、`:17`、`:40`（20/20）、`:173`（19/19 历史）。
- `docs/guanlan-02-foundation.md:23,26,84`（20/20、16/16）。
- `docs/INDEX.md:57`。
- `docs/guanlan-07-audit.md:52,63,80,95`（多处「契约 20/20 未受影响」，历史审计可保留但口径要更新）。
- `docs/ai-optimization-1210.md:70,71,76,83`（本轮用户诉求与契约观察，迁移后需改写结论；`:50,57-59` 为 Lead 已写入的阶段一结论，本身需随实际迁移结果更新）。
- 文档里写死引擎路径、迁移后需改的点：`docs/guandan-l0-governance.md:15-17,23,76,102-104,129,339-354`；`docs/L1-HANDOFF.md:122-124,129,135,143,220`；`docs/guanlan-01-charter.md:16,58`；`docs/guanlan-02-foundation.md:41-43`；`docs/guanlan-06-reports.md:32`；`docs/guanlan-07-audit.md:20,73,79`；`docs/guandan-l1-archive.md:57,62,64,104`；`docs/ai-optimization-1210.md:41,67,70,76`。
- 报告里同类引用（`reports/v2-decision-map-1210.md:169,187,194`、`reports/v2-capability-gap-1210.md:130,152,157,163,168`、`reports/decoupling-depgraph-1210.md:184-186`）多为历史快照，按治理 `:54` 可保留为当期记录，另写新报告。

### 3.3 `package.json`、`deploy.sh`
- `package.json:14`：`test` 串接 `check_contract.mjs && check_l0_modules.mjs && check_experiments.mjs --strict`，`test:full` 追加 `check_determinism.mjs`。**工具名与调用方式不变，无需改**；若契约项数变，`check_contract.mjs` 自己动态输出新 N/N。
- `deploy.sh:36`：调 `tools/verify_deploy.mjs` 做端到端验证，与本议题无关；`deploy.sh:7-36` 无引擎文件路径硬编码。**无需改**。
- `scripts/generate_retirement_candidates.mjs:125`：**硬编码「L0_CONTRACT 20 文件……check_contract.mjs 20/20」文案**，契约项数变化后必须改这句（否则退役候选的完成判据文案失真）；`:162` 的 `protectedFiles: Object.keys(contractFiles).length` 是动态的，不用改。
- `scripts/generate_cluster_config.mjs:125-133`：硬编码 bundleFiles 工具清单，若工具文件移动才改。

---

## 4. 实验账本：`dsh.experiments.json` 的 owner 与 `AUTHORITATIVE_FLAGS`

### 4.1 owner 字段（23 条，路径需迁移）
全量 owner 见 `dsh.experiments.json:36,65,93,120,147,174,201,229,256,284,312,340,368,396,426,453,484,511,538,565,591,618,646`。其中指向**引擎文件**的 13 条：
- `:36` `games/guandan/ai_mcts.js` → 迁 v1 后改新路径
- `:65` `games/guandan/ai.js` → 迁/拆后改
- `:93` `games/guandan/engines/v1.js（策略实现 games/guandan/tribute.js）` → v1.js 路径改；tribute.js 留底座则保留
- `:120` `engines/v2.js、engines/v2/compo.js` → 两项都改
- `:147` `engines/v2.js、engines/v2/role.js` → 两项都改
- `:174` `engines/v2/mlbel.js` → 改
- `:201` `engines/v2/mlbel.js` → 改
- `:229` `engines/v2/role.js` → 改
- `:256` `engines/v2.js` → 改
- `:284,312,340,368` `engines/v2/compo.js` → 4 处都改
- `:396` `games/guandan/ai_mcts.js` → 改
- `:426` `games/guandan/ai.js` → 改
- `:453` `games/guandan/endgame.js` → 若 endgame 留底座则**保留**（本清单按保留处理）
- `:591` `games/guandan/ai_mcts.js` → 改
- `:646` `games/guandan/endgame.js` → 同上，保留
非引擎 owner（保留）：`:484,511` platform/style_capture.js、`:538` platform/ws.js、`:565` tools/trace_decisions.mjs、`:618` tools/cluster.mjs。

**写法建议**：owner 是自由文本（check_experiments.mjs 只校验字段存在，`:61-63`，不解析路径语义），迁移后按实际新路径逐字改；`v1-tribute` 的复合写法（`:93`）保留「facade（策略实现 底座）」格式即可。

### 4.2 `AUTHORITATIVE_FLAGS` 是否受影响
- `tools/check_experiments.mjs:42-49` 的 `AUTHORITATIVE_FLAGS` 是 **GD_* 开关名**列表（23 个 flag），与文件路径无关；`:83-87` 只比对账本里的 `flag` 名是否齐全。**结论：把引擎文件移出契约不影响此名单**。
- 触发改动的条件只有：新增实验开关（如 `docs/ai-optimization-1210.md:72` 预告的 `GD_V2_TEMPO`/`GD_V2_TOPGUARD`）要登记进 `dsh.experiments.json` **且**加入 `:42-49`；与目录迁移是两件事。
- `dsh.experiments.json:2` 的 `$comment` 与 `docs/guandan-l0-governance.md:329-361` 的开关位置表含文件路径（如 `ai.js:442`、`tribute.js / engines/v1.js:52`），迁移后位置列需改写（治理 §11.3 表），但 flag 名不变。

---

## 5. 双端同步机制（commit-tree 成对提交）

证据：`docs/L1-HANDOFF.md:76-101`（§3 双端同步）、`docs/guanlan-01-charter.md:76`、`docs/guandan-l0-governance.md:21`。

**机制**：dev（本机）与 prod（HCX `/home/baiyefeng/Codebase/muse-games`，`docs/L1-HANDOFF.md:11`）是**两个独立 git 仓库**（`:12`），靠「同 metadata 成对提交」保证 commit hash 一致——hash 由 TREE+父+作者+日期+说明决定，与仓库无关。

**具体步骤（照抄 `docs/L1-HANDOFF.md:84-101`）**：
1. 同步工作树：`git ls-files -z | tar --null -czf - -T - | ssh -o ProxyCommand=none -p 12403 -i ~/.ssh/id_ed25519 baiyefeng@149.30.242.156 'cd /home/baiyefeng/Codebase/muse-games && tar xzf -'`（`:85-88`；SSH 直连走 `ProxyCommand=none`，走 Clash 会 Broken pipe，`:78-81`）。
2. 先比对两端 `git ls-tree -r HEAD` 确保 TREE 相同（`:101`）。
3. 两端**各**用 `commit-tree` 提交（不要用 `git commit`，`:90`）：
   ```
   TREE=$(git write-tree); BASE=$(git rev-parse HEAD)
   GIT_AUTHOR_NAME='L0-canonical' GIT_AUTHOR_EMAIL='l0@canonical.local' \
   GIT_COMMITTER_NAME='L0-canonical' GIT_COMMITTER_EMAIL='l0@canonical.local' \
   GIT_AUTHOR_DATE='<逐字相同的日期>' GIT_COMMITTER_DATE='<同一日期>' \
   git commit-tree "$TREE" -p "$BASE" -m '<逐字相同的说明>'
   ```
   （`:92-97`）。要求两端 TREE/BASE/日期/说明逐字相同、作者固定 `L0-canonical`（`:101`）。
4. 本端 `update-ref refs/heads/dev <hash> && git reset --hard <hash>`；远端 `update-ref refs/heads/main <hash>`（`:98-99`）。
5. 落地后按 §4（`:103-113`）：查未完成对局为 0 → 同步+成对提交 → `sudo systemctl restart muse-games muse-games-test` → `ps -eo pid,lstart,args` 核进程启动时间晚于提交 → `/api/health`。

**改结构后如何保持一致**：
- 上述流程**完全不变**——变的是第 2 步 TREE 的内容（文件增删/改名/SHA 变了），但两端用同一份工作树同步，TREE 自然相同，hash 仍成对一致。
- 唯一新增约束：若把引擎文件**移出** `games/guandan/`，必须确认集群 `bundle`（`dsh.cluster.json:127-130,209-212,285-288` 的 `"games/guandan"` + `"tools"`）仍覆盖新位置，否则远端跑分拿不到新代码（需确认目标目录）。
- prod 侧门禁核对按 `docs/L1-HANDOFF.md:38-44`：只做秒级静态（HEAD 一致、契约 N/N、模块 16/16、identify 58/58、env 核对、进程时间、health），**不重跑对局**（`:32-36`）。

---

## 6. 测试影响

- 全仓仅 3 个 `*.test.js`：`platform/auth.test.js`、`platform/ws.test.js`、`games/guandan/identify.test.js`（`find` 实测）。
- 直接 import 检查（grep + 逐文件头）：
  - `games/guandan/identify.test.js:3-4` → `./identify.js`、`./rules.js`（底座，保留）
  - `platform/auth.test.js:18-19` → `./auth.js`、`./db.js`（平台层）
  - `platform/ws.test.js:21-23` → `./auth.js`、`./db.js`、`./ws.js`（平台层）
  - **无任何 test 直接 import `ai.js`/`ai_mcts.js`/`endgame.js`/`belief.js`/`engines/*`**（grep `ai\.js|ai_mcts\.js|endgame\.js|belief\.js|tribute\.js|engines/v1|engines/v2` over `*.test.js` = 0 命中）。
- **结论：目录重组不涉及测试文件路径改写。** 间接影响只有 `tools/check_l0_modules.mjs:38` 子进程跑 `identify.test.js`，其路径 `games/guandan/identify.test.js` 不在迁移范围。
- 注意区分：`tools/*.mjs` 里很多是「脚本式测试」（如 `tools/test_record.mjs:9`、`tools/v2_ab_test.mjs:13`、`tools/_feat_consistency_check.mjs:3`），它们 import 引擎文件，**但不是 `*.test.js`**，不进 `npm test`；若 `ai.js` 迁移，这些脚本要跟改路径（见 §2b/§7 的 `reports/decoupling-depgraph-1210.md:182`）。

---

## 7. 改动清单速查（给 Lead）

| 序 | 改什么 | 文件:行证据 | 性质 |
|---|---|---|---|
| 1 | 从 `L0_CONTRACT.json.files` 删除 v1 3 项 + v2 5 项（+ ai.js 视拆分决定） | `L0_CONTRACT.json:6-11,12-16,44-69,100-104` | 必改 |
| 2 | `check_contract.mjs` 本体 | 无硬编码 20，动态遍历（`:25,40-48`） | **不用改** |
| 3 | `check_l0_modules.mjs` | 16/16 动态（`:19-20,63`）；identify 67 写死但不受影响（`:40`） | **不用改**（除非 engines/index.js 迁移） |
| 4 | `check_determinism.mjs:27`、`arena_core.mjs:5,6`、`worker.mjs:27`、`baseline.mjs:53` | 改 `ai.js`/注册表路径 | **必改**（若迁移） |
| 5 | `dsh.experiments.json` 13 条引擎 owner 改路径 | `:36,65,93,120,147,174,201,229,256,284,312,340,368,396,426,591`（+ endgame `:453,646` 视是否留底座） | 必改 |
| 6 | `check_experiments.mjs` AUTHORITATIVE_FLAGS | `:42-49` 是 flag 名 | **不用改**（除非新增 GD_* 开关） |
| 7 | `scripts/generate_retirement_candidates.mjs:125` 的「20 文件/20/20」文案 | 硬编码 | 必改 |
| 8 | docs 计数与路径（governance/L1-HANDOFF/guanlan-02/INDEX/ai-optimization 等） | 见 §3.2 | 必改 |
| 9 | `dsh.cluster.json` bundle `"games/guandan"` + `"tools"` | `:127-130,209-212,285-288` | 仅当引擎移出该目录才改 |
| 10 | 双端 commit-tree 成对提交 | `docs/L1-HANDOFF.md:84-101` | 流程不变，照做 |
| 11 | 测试文件 | 无直接 import 引擎 | **不用改** |

---

## 8. 需确认（禁止猜值）

1. `ai.js` 是整项移出，还是拆为 core/candidate（客观函数留底座）+ v1/decision（移出）？直接影响保留/移出项数与所有 import 工具。
2. `belief.js`/`endgame.js` 最终归底座还是引擎？本报告按 `reports/decoupling-depgraph-1210.md:127,129` 建议首轮留底座，但最终由用户拍板。
3. `bc_runtime.mjs`（工具、P-2）与 `engines/index.js`（注册表出口）是否仍纳入「只锁底座」的门禁范围。
4. 引擎文件的新目录形态（`engines/v1/`、`core/` 等）与 `dsh.cluster.json` bundle 是否需随之调整。
5. 若新增 `GD_V2_TEMPO`/`GD_V2_TOPGUARD`（`docs/ai-optimization-1210.md:72`），需同步 `dsh.experiments.json` + `AUTHORITATIVE_FLAGS`——这是独立任务，别与目录迁移混在一起。

（完）
