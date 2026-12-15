# 掼蛋 AI 错牌系统性优化 · 会话备忘（2026-12-10）

> 本文件是本轮（跨会话）的工作入口。新会话先读这里，再读 reports/ 下两份摸底报告。
> 结论落纸处：本项目 docs/ 与 reports/（不是 /root/ops，那套是运维域）。

## 一、用户指令（原话要点）

1. 真人参与的牌局打了不少，还邀请了朋友进来（两个真人参与的局）。
2. AI 引擎性能不够，经常出匪夷所思的牌：**空放炸弹**；**最后没几张时不会顶牌，出小牌让下家过** —— 低级错误。
3. **按两个 AI 引擎分开**，系统性研究；两个引擎分开优化。
4. **先搞一个，再搞一个。目前集中搞第二个——v2 谋定。**
5. **集群已经搞好了，能正常运作。跑大量数据的时候就用集群。**
6. **数据摸底或类似事情，能用代理就用代理（子代理）。**

## 二、已确认事实（本轮摸底）

| 项 | 结论 |
|---|---|
| 引擎映射 | v1=磐石（搜索/默认），v2=谋定 Tactician（知识/实验）。见 `games/guandan/engines/index.js` |
| 生产库 | 339 局 / 34252 动作；293 单真人、30 两真人局；真人用户 7(筱埜,317)、152(从小没人爱,24)、148/149/155 |
| 致命缺口 | `matches`/`match_players` **都不记 engine**（只有 ai_tier/display_name）→ 无法按引擎归因对局 |
| 可用归因源 | 生产 `GD_CAPTURE_STYLE=1` → `~/style-capture.jsonl`，**每行带 engine**（v1 1902 / v2 860）+ `replay.hands` 四家手牌快照 + AI 建议 + 真人动作 |
| 样本拉取 | 已复制到 `data/style-capture-prod-1210.jsonl`（2762 条，2.9MB），分析只在 dev 做 |
| 集群 | `/root/workspace/dsh-cluster`，2026-12-10 probe 5/7 在线：本机proot / WSL(i7) / Pixel6Pro / 恒创云HCX / 腾讯云Win；TC(连接重置)、P50Pro(SSH 255) 离线 |
| 集群红线 | 非 192.168.60.x 网段必须 `DSH_CLUSTER_LAN=0`；节点失败不补局，核对 JSON 的 games 字段；HCX 自机检测勿手动改 |

## 三、本轮派出的子代理

| 代理 | 任务 | 交付物 | 状态 |
|---|---|---|---|
| 数据摸底代理 | 真人局/采集样本与引擎归因、错牌样本统计 | `reports/ai-survey-1210.md`（272行） | ✅ 已交付、Lead 已审核 |
| 代码地图代理 | v2 决策链、炸弹/残局顶牌逻辑定位、L0 改动边界 | `reports/v2-decision-map-1210.md`（252行） | ✅ 已交付、Lead 已逐行核验代码行 |

> 纪律：严格串行子代理，Lead 逐一审核；代理产出必须核对文件 + 实跑验证，不能信口头报告。

## 三·五、数据代理正式结论（Lead 审核后）

1. **引擎归因**：只有 `style-capture-prod-1210.jsonl` 的 `engine` 字段可靠（v1 1902 / v2 860）。DB 无 engine 列；AI 名字只映射 tier（`lobby.js:20-27,187-204`），经验上 tier4→v1、tier5→v2、tier2 混杂——仅启发，不可当字段用。
2. **关联口径**：`room_id` 会碰撞（room_1=225局），**`(room_id, seed)` 100% 关联**（122局/2762行）到生产 matches；引擎标签仍取 JSONL。
3. **错牌候选**：v2 860 条中 463 条 `match=false`（真人没跟建议，53.8%）：建议play真人pass 168、同动作不同牌 260、建议pass真人play 35。注意：真人没跟≠AI 错牌，需规则层二次判定。
4. **重放可行性**：`replay.hands` 是四家完整手牌（2762/2762），可重建。残局候选（己方≤8且他家≤12）v2 有 133 条，炸弹候选 121 条。判定「空放炸弹/不顶牌」需自写规则层 + 固定 v1 RNG；`endgame.js` 求解器只给最优动作不判错。
5. **全库分引擎**：要对 339 局全分类需给 matches 补 engine 列（本轮禁止改生产结构，仅记录为后续可选）。

| 缺口表代理 | v2 知识模块能力盘点 + 决策主干缺口表 + 施工地图 | `reports/v2-capability-gap-1210.md`（219行） | ✅ 已交付、Lead 已核验关键事实（situ 死代码/契约清单/flag名单） |
| 依赖图代理 | 引擎文件 import 依赖图 + 目录重组断链清单 | `reports/decoupling-depgraph-1210.md` | ✅ 已交付、Lead 已核验（反向依赖为零） |
| 门禁影响代理 | L0契约/工具链/双端同步对引擎文件路径的引用 | `reports/decoupling-impact-1210.md` | ✅ 已交付、Lead 已审核 |

## 四·五、解耦可行性结论（四报告合流，Lead 审核后）

用户指令（2026-12-10 20:2x）：**先把 v1/v2 彻底解耦——底座归底座，两引擎独立发展，从门禁放出来，各自归目录或标特殊标识。** 分两阶段：阶段一物理归目录+移出门禁（本轮），阶段二决策层独立（后续）。

**三个关键可行性事实（已实测核验）**：
- 内核四个文件（ai.js/ai_mcts.js/belief.js/endgame.js）**对引擎层零反向依赖** → 移动文件不会污染内核，物理解耦安全。
- `check_contract.mjs`/`check_l0_modules.mjs` **完全数据驱动**（N/N 动态遍历），改契约项数无需改工具；只有文档里写死的「20/20」字样要同步。
- **无任何 `*.test.js` 直接 import 引擎文件** → 目录重组不涉及测试路径改写。

**契约 20 项分类**：保留底座/工具 12 项（evaluation/rules/identify/actions/replay/capabilities/game/tribute/belief/endgame/bc_runtime/engines-index），移出引擎 8 项（v1: ai.js/ai_mcts.js/v1.js；v2: v2.js/compo/role/mlbel/featB35）。`tribute.js` 判底座（P1 上移的共享策略，v1/v2 全走它）。`ai.js` 混合（客观函数 enumeratePlays/estimateHands + 决策 CFG/decide/shouldYield）——阶段一整项移出到 v1 目录，阶段二再拆。

**阶段一改动清单**（详见 reports/decoupling-impact-1210.md §7）：①契约删 8 项引擎；②`check_determinism/arena_core/worker/baseline` 改引擎 import 路径；③`dsh.experiments.json` 13 条 owner 改路径；④`generate_retirement_candidates.mjs:125` 文案；⑤docs 计数与路径；⑥双端 commit-tree 成对提交（流程不变，TREE 变）。`check_contract`/`check_l0_modules`/`check_experiments`/测试文件不用改。

## 四、三份报告的合流结论（Lead 审核后，2026-12-10）

**用户拍板的架构原则**：L0 共享基础设施保持共享；两个引擎依托同一基座分方向独立演进，分别优化。

**核心诊断**：v2 号称知识驱动，但知识层（compo/role/mlbel）默认全关，situ.js 是死代码，trib.js 空 shim；领出/跟牌/残局/炸弹四阶段全回落 `tier2Decide`→tier4 直穿 MCTS（v1 内核）。**v2 寄生在 v1 的路上**，没有自己的决策主干。两类错在 v2 侧均无自有知识兜底。

**施工方向（用户已认可）**：不动 P-1 共享内核（ai.js/ai_mcts.js/endgame.js，改了会连累 v1）；新增 v2 专属知识模块 `tempo.js`（炸弹时机）+ `topguard.js`（残局顶牌），纯函数后处理在 v2 入口拦截。

**关键事实（已核验）**：
- 契约 20 项里 v2 相关 5 项（v2.js/compo/role/mlbel/featB35，P-2）；situ.js/trib.js/新模块不在契约。
- 接线必改 P-2 的 v2.js ⇒ 需更新其 sha、check_contract 20/20、双端同 commit-tree。
- 新增 `GD_V2_TEMPO`/`GD_V2_TOPGUARD` 默认 '0' 零行为变化；须登记 dsh.experiments.json + `tools/check_experiments.mjs` 的 AUTHORITATIVE_FLAGS（硬编码名单）。
- 禁复用退役的 GD_BOMB_TIMING（负收益）/GD_EG_MAX4（中性）。
- 阈值沿用 oppMin<=3/myCards<=6 仅作初值，必须固定 RNG 重放 + A/B 验证后定档，禁猜值。

**治理观察（用户观点，待 v2 独立后处理）**：L0 契约混装了两个引擎的核心文件（v1 的 ai.js/ai_mcts.js 标 "v1 搜索核心"，v2 五项列 P-2）。用户主张门禁应只锁基础设施。顺序：先让 v2 长出决策主干 → 再把引擎文件从 L0 契约分层出去 → 各自独立优化。**本轮不动契约结构。**

## 五、方案升级：大规模重构（用户 20:3x 拍板）

用户先选「底座也分目录 + ai.js 阶段一就拆」，在被告知循环依赖障碍后明确：**「我要的就是大规模重构。」** 阶段一从"轻量物理归位"升级为"一次做对"：

- 底座、v1、v2 三层物理分离；ai.js 阶段一就拆（客观函数归 foundation、决策逻辑归 v1）；循环依赖一并解开；30+ import 全重写；全量回归验证。
- 契约从 20 项缩到 12 项底座引擎全移出；门禁只锁底座。
- 用户接受大工作量与高风险，但要求结构彻底干净。

**设计代理已派**：reports/ai-split-design-1210.md——精确依赖矩阵、循环依赖诊断、ai.js 拆分方案、30+ import 改写清单、零行为变化验证、风险回退。报告回来后出最终施工计划再动手。

**设计报告结论（reports/ai-split-design-1210.md，320行，Lead 已审核）**：
- 循环依赖精确诊断：环②`ai↔endgame` 是模块级、能力层单向（endgame.js:20 只借 enumeratePlays，不借 decide），拆后自动消失；**唯一真环 `ai.js↔ai_mcts.js` 100% 在 v1 内，是刻意互递归，保留**。belief.js 不在环内。
- 全仓实测 **53 文件 59 条 import**（远超预估 30+）：4 客观导出（enumeratePlays/estimateHands/setRng/TIERS）归 foundation，5 决策导出（decide/decideWithCfg/shouldYieldToPartner/styleToTier/CFG）归 engines/v1；foundation 对 v1 零 import。
- **最小妥协点**：v2 借的 decide 不能塞进 foundation（内部全是 v1 偏好）。用 `engines/v1/compat.js` 一行 re-export 桥，v2 只改调用标识符，待 v2 长出自有决策核心后删。这是阶段一最深解耦。
- 三个易漏必改：`check_style_axes.mjs:424` 硬编码源码扫描 ai.js；20+ 工具顶层 mutate `CFG[t].mctsBudget` 须保持单例；setRng 模块级 RNG 须单例。
- 零行为验证：同 seed 两次 hash diff + determinism 12/12 + 30 组 + 客观函数快照 diff。

**五报告清单**：ai-survey / v2-decision-map / v2-capability-gap / decoupling-depgraph / decoupling-impact / ai-split-design（6 份）。

## 七、重构施工进度（2026-12-10 完成）

**基线已锁定**：determinism 12/12 + 客观函数哈希 `99ee94df073a3f400497541062f7bdd8b38a078a9398aabf3ccecd3590700a41`。

分工串行执行（用户选「派子代理分工」，Lead 逐一审核）：
1. ✅ 代理A foundation：games/guandan/foundation/{rng,enumeration,endgame,belief}.js。Lead 复验哈希一致、对 v1 零 import。
2. ✅ 代理B v1决策层：engines/v1/{index,decision,ai_mcts,compat}.js。Lead 独立跑 36 组决策比对 mismatch=0。
3. ✅ 代理C v2+注册表：v2.js 改指 foundation + compat；v2/*.js 改 enumeration；engines/index.js 改注册路径。代理自测 24/24 决策一致。
4. ✅ Lead：批量改写 41 文件静态 import + 5 处动态 import + check_style_axes:424 源码扫描 + baseline hash 列表 + check_platform_style:565 K5 钩子；契约 20→14；账本 17 条 owner；文档 5 篇同步。
5. ✅ 全局验证全部通过（见下）。
6. ✅ 提交 `d56af3b`「refactor: 引擎解耦」，工作树干净。
7. ⏳ 双端同步 + 部署（待用户确认）。

**零行为变化证据（全部实跑）**：
- 客观函数快照哈希 `99ee94df…` 与基线逐字节一致
- determinism 12/12 全字段一致；30 组 30/30 consistent
- style_axes **29/29 通过**（含 F 组源码扫描改指 decision.js）
- 契约 14/14、模块 16/16、experiments 严格校验通过、单测 89 个
- 集群 worker 烟测 v1/v2 各 2 局 errs=0
- 60 文件改动 180 插入/158 删除，绝大部分是 import 行

**已知事实**：
- style_axes 完整自检耗时约 12 分钟（proot 慢），不是死循环；串行跑门禁要留足时间。
- 原内核文件（ai.js/ai_mcts.js/endgame.js/belief.js/engines/v1.js）保留原位不删——历史基准工具（endgame_bench/belief_bench/_eg2_bench/v3.mjs/check_platform_style 旧引用）仍在用。
- v2 入口实际是 `engines/v2.js`（不是设计稿写的 v2/index.js），注册表指向 `./v2.js`。

## 八、重构后的架构（当前事实）

```
games/guandan/
├── foundation/{rng,enumeration,endgame,belief}.js   ← L0 客观底座（P-1，契约内）
├── engines/
│   ├── index.js        ← 注册表（契约内）
│   ├── v1/{index,decision,ai_mcts,compat}.js  ← v1 磐石（不在契约）
│   └── v2.js + v2/{situ,compo,role,mlbel,featB35,trib}.js ← v2 谋定（不在契约）
├── [L0 底座] evaluation/rules/identify/actions/replay/capabilities/game/tribute
└── L0_CONTRACT.json    ← 14 项，只锁基础设施
```
- 契约 14 = 原底座 10 + foundation 4。**v1/v2 引擎文件全部移出**，由引擎自有 A/B 门禁负责。
- compat.js 是 v2 借 decide 的唯一桥，v2 长出自有决策核心后删除。

## 九、下一步

1. **部署确认**：重构已提交 dev（`d56af3b`），生产仍在 `9b39abb`。按 stepwise 纪律等用户明确说上线再走双端 commit-tree 同步 + 重启。
2. **阶段二**：v2 决策独立——新建 tempo.js（炸弹时机）/ topguard.js（残局顶牌），断 compat 桥，然后复现错牌 + 集群 A/B。

## 六、错牌优化（重构完成后再做）

复现 → tempo.js/topguard.js → 开关登记 → 集群 A/B ≥400 局 → 部署落纸。v1 内核缺陷（shouldYield 漏传参）留 v1 独立议题。
