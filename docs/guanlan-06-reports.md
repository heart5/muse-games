# 掼蛋 AI 工程 · 06 阶段报告索引

> 定位：把历史阶段报告合并整理后的**正式文档导航表**。
> 2026-12-09 起，原 60 篇阶段报告已合并为 6 篇正式文档（用户授权的收尾整理）；
> 本文只做索引，结论与细节以正式文档为准。
> **2026-12-16 口径**：本轮新增 16 份报告已按主题登记如下（1215 治理收尾 3 + 1216 MCTS/收尾 7 +
> v3 阶段2 2，另 4 份此前已在"2026-12-15 新增"节登记）；加原有 1215 报告，本轮报告总数口径 **33 份（增补）**
> （清单以 `reports/` 目录为单一来源，目录实有 84 份）。报告正文不重复，细节回原报告查。

## 正式文档（6 篇，按边界分家）

### 游戏（muse-games）

| 文档 | 覆盖范围 | 要点 |
|---|---|---|
| `reports/game-foundation.md` | L0 共享底座 + L1 三轴体系 | 牌力统一、基线重立、时钟确定性修复、风格真生效；含原报告纠错块 |
| `reports/game-platform-and-delivery.md` | L2 平台层 + L3 交付物 | 状态生命周期/体验修复、卡顿瓶颈结论、v4 引擎否决、证据链保留原则 |
| `reports/game-p1-engine.md` | P1 引擎重塑与开关实验 | 各开关判定（follow-floor 负收益/lead-opening 正收益/eg-max4 中性退役）、集群切换 |
| `reports/game-experiment-governance.md` | 实验声明治理 + A 阶段模块化 | 23 条账本、--strict 门禁、逐决策读 env、ab_core 内核、退役自动化、F1~F11 |
| `reports/cstyle-styled-rollout-1213.md` | C 阶段风格进 rollout 受控接线 + 集群 A/B + 退役 | 总控拍板方案二→集群 400 对 49.4%(395:405) CI[45.9,52.8] 跨 50% ⇒ 中性/inconclusive，不放宽治理§七；2026-12-14 按§11.2 三清理退役（引擎回退至 1e87ea3 逐字节一致），C 阶段关闭 |
| `reports/dstage-hardrule-1214.md` | D 阶段第一积木：MCTS 硬规则阈值参数化 | `GD_MCTS_BLOCK_AT` 默认未设→3 逐字节等价、逐决策读 env；集群 400 对 49.6%(397:403) CI[46.2,53.1] 跨 50% ⇒ 中性，2026-12-14 按§11.2 三清理退役、引擎回退 `51f436f5` 逐字节一致 |
| `reports/eg2-adversarial-recheck-1214.md` | GD_V2_EG2 残局对抗解复验 | 历史 §27 负向 38.5%；本轮 tier3 同档复验 38.8%(310:490) CI[35.4,42.1] 负向坐实、复现历史；用户拍板连 P-1 `endgame.js` 本体一起删 + 契约哈希更新至 `ad7e6c53`，§11.2 三清理退役，默认轨迹 SHA `eadf12d7` 逐字节等价 |
| `reports/belief-ess-1214.md` | D 阶段第三积木：信念 ESS 阈值 A/B | `GD_BELIEF_ESS` 默认未设→0.25（P-1 `belief.js` 逐字节等价）；tier5/v1 集群 400 对 51.4%(411:389) CI[47.9,54.8] 跨 50% ⇒ 中性，§11.2 三清理退役、代码逐字节还原 `b8a7baeb`、契约哈希不变；空对照 47.5% + 40对自检互补和 92.5% 通过；D 阶段全部收口关闭 |
| `reports/next-session-plan-1214.md` | ABCD 收口后整体核查与收尾建议 | belief-ess 退役收尾 7 文件未提交未同步生产（+2 JSON 换行符瑕疵）；门禁全绿；战略判断 MCTS 已挖到局部最优（8 实验仅 1 正向），建议停止搜刮式小步 A/B |
| `reports/candidate-ranker-100x-1214.md` | 候选排序器「×100 重放降方差」方向复核 | 方向非空白、2026-12-02 已完整跑过一轮双败证伪（RA 相关性 0.093 系 tier2 有偏、离线 0.7755 实战 -30 点系排序≠估值脱钩）；conviction「不要再预测赢面」；唯一可行前提=先证 tier3 无偏重放抬相关性；更优替代=对手手牌预测辅助任务 |
| `reports/v2-cfg-decoupling-1214.md` | v2 专属档位表解耦（纯重构，零行为变化） | 新增 `engines/v2/cfg.js`（CFG/tierCfg/effectiveCfg 逐字快照自 shared/decision_base.js:18-64），v2.js/base.js import 改指 v2 本地表；双树哈希 13 项全一致 + 16/16 门禁 + 12/12 确定性 ⇒ 改 v1 档位不再影响 v2；遗留 base.js:188 shouldYield 仍指 v1 口径待独立 A/B |
| `reports/v2-yield-switch-1214.md` | v2 MCTS 让权口径切换 A/B → 判负退役 | 门控期默认逐字节等价（digest b823ae23…）+ 差异探针证实非死开关；前置信号本机不可行（tier4 单决策≈6.2s、120 局需数小时），依据历史同类 fix-yield-bomb 负向定论（46.1%, p=0.028）lead 拍板不上集群、判负退役；删 flag 门控、policy.shouldYield 回退 v1 口径（本次净改动 0），账本转 retired+evidence、flag 移出权威清单；结论「v2 保持 v1 让权口径是有益配合」 |
| `reports/v2-objective-decoupling-1214.md` | 两引擎彻底解耦 · v2 客观属性自有化 | v2/base.js 从 shared/decision_base.js import 的 3 符号（TYPE_HARDNESS/isBombType/shouldYieldToPartner）快照到新 v2/objective.js；base.test.js 的 effectiveCfg 改指 v2/cfg.js。mcts.js 早已不反向依赖 decision_base，无需改。v2 生产源码对 decision_base 零 import，该文件变 v1 独占；三符号语义全等 + 双树轨迹 SHA 7cb2fe34… 一致 + 16/16/14/14/12/12 门禁全绿；代价：shouldYield 两份快照不再自动同步 |
| `reports/guandan-rl-v3-engine-1215.md` | **v3 潜渊（guandan-rl 学习型引擎）上线** | 引入 guandan-rl 作第四引擎 `engines/v3.js` + `v3_worker.js`（HTTP 调 HCX 常驻决策服务 :7101，systemd `gd-decide.service` 托管）；`sanitizeMove` 双校验（identify+canBeat）；用户可选（前端平铺三选默认 v1 + 平台 `get_engines`/`sanitizeEngineId` 白名单）；生产部署 6/6 端到端 + 契约 14/14 + 模块 16/16。附带报告：`guandan-rl-rule-diff-1215.md`（规则对齐）、`guandan-rl-hcx-preview-1215.md`（HCX 预演）、`guandan-rl-adapter-prototype-1215.md`（最小原型）、`v3-design-1215.md`（设计）、`v3-calibration-probe-1215.md`（校准探测） |

### 2026-12-15 新增（1215 系列 + 会话 1–5，按主题）

| 文档 | 覆盖范围 | 要点 |
|---|---|---|
| `reports/v3-ab-final-1215.md` | v3 潜渊 vs v1 磐石 400 对 A/B 最终结论 | tier5 同档 400 对 v3@v1 = 44.8%（179:221，CI[39.9,49.6]，p=0.036）显著负向；空对照 v1@v1 55%（p=0.32 不显著）；结论：默认 v1、v3 保留但不建议启用，是否撤掉选项待用户拍板 |
| `reports/v3-multinode-ab-launch-1215.md` | v3 多机改造 + v1-vs-v3 A/B 开工 | host 走 env（GD_DECIDE_HOST）、ufw/安全组放行 7101；昏招复现 35 手 23 手复现（65.7%），差异根因=belief 状态未采集 |
| `reports/value-net-mcts-infeasible-1215.md` | 价值网络辅助 MCTS 可行性判定 | 判不可行，MCTS 已到局部最优；引用 `mcts-perf-closeout-1215.md`（须随账本一并提交） |
| `reports/mcts-perf-closeout-1215.md` | MCTS 性能优化两条路线收口 | 路径 A（领出剪枝 GD_MCTS_LEAD_TOPK）提速 7× 仅占热点 1% 推迟 A/B；路径 B（estimateHands）实测只占 0.7% 证伪终止；接受 4.6s 现状 |
| `reports/v2-lead-topk-cap-1215.md` | GD_MCTS_LEAD_TOPK 路径 A 收口 | 默认 0 不剪枝逐字节等价、K=12 命中全量最优 92.5%；账本 `mcts-lead-topk` active（须随账本一并提交） |
| `reports/l2-platform-p0-fix-1215.md` | 会话1：L2 平台层 P0 修复 | platform/ 改动成果落纸（未提交工作区） |
| `reports/l0-rules-hardfix-1215.md` | 会话2：L0 规则硬修 | games/guandan L0 契约/规则改动成果落纸（未提交工作区） |
| `reports/l1-belief-refactor-1215.md` | 会话3：L1 信念层重构 | 信念层中性可上线，A/B 验收见 §五（未提交工作区） |
| `reports/l3-frontend-fix-1215.md` | 会话5：L3 前端修复 | public/ 改动成果落纸（未提交工作区） |

> 提交注记：以上 1215 系列中 `v3-multinode-ab-launch`、`mcts-perf-closeout`、`v2-lead-topk-cap`
> 与会话 1–5 四份报告为未跟踪新文件，须与引用它们的账本/文档一并提交，否则干净 clone 上引用悬空。

### 2026-12-15 治理收尾（新增，按主题）

| 文档 | 主题 | 一句话结论 |
|---|---|---|
| `reports/governance-closeout-1215.md` | 治理 | flag 反向扫描、账本/报告一致性修复与文档同步收尾；工作区未提交 |
| `reports/a1a2-security-closeout-1215.md` | L2/L3 安全 | A1 服务端白名单 + CSP、A2 排行榜按 user_id 定位落地（纯 L2 + L3 一段，未碰三引擎） |
| `reports/b-class-closeout-1215.md` | 工具/平台 | A3 重名串分彻底修（userId）+ B1 baseline 口径（<120 局只冒烟、≥120 才断言）+ B2 dsh-cluster 源头清理，见 `guanlan-04-platform.md` |

### 2026-12-16 MCTS / C1 / 方案 A（按主题）

| 文档 | 主题 | 一句话结论 |
|---|---|---|
| `reports/endgame-suit-key-c1-1216.md` | L0（C1） | `GD_ENDGAME_SUIT_KEY` 默认关逐字节等价，修残局 handKey 花色串键（客观结构性修复，账本 active） |
| `reports/mcts-sharing-diagnosis-1216.md` | L1（诊断） | "共享工具 vs 引擎性格"分类判据：endgame 客观题可共享，搜索策略应注入；只读分析 |
| `reports/mcts-p1-pair-closeout-1216.md` | L1（治理） | 两个 P1 带 flag 默认关 + 方案 A 上移性格三件事收口；均未改默认行为、未 commit |
| `reports/mcts-pass-world-p1-1216.md` | L1（P1-2） | `GD_MCTS_PASS_SAME_WORLD` 默认关逐字节等价；集群 400 对 50.0%（400:400）中性/inconclusive，不启用 |
| `reports/mcts-time-budget-p1-1216.md` | L1（P1-1） | `GD_MCTS_FIXED_BUDGET` 默认关逐字节等价；集群 400 对中性/inconclusive，不启用 |
| `reports/mcts-profile-planA-1216.md` | L1（方案 A） | 4 处写死性格上移到 v1/v2 独立 profile、默认等价（三路输出=旧基线），不新增 flag |
| `reports/mcts-planA-closeout-1216.md` | L1（收尾） | 方案 A 集群 120 对冒烟 45.0%/err=0 与基线一致；已提交 `3695de1` 部署生产（23/23 端到端通过） |

### 2026-12-16 v3 潜渊阶段2（按主题）

| 文档 | 主题 | 一句话结论 |
|---|---|---|
| `reports/v3-stage2-history-1216.md` | v3（阶段2 改造） | 根因链：`game.history` 完整但 node 只发 4 字段、服务每请求清零、Rust `set_view` 清零 played/history。S1 Rust 加 5 可选参数 + 重编 `_core`；S2 服务端透传；S3 v3.js 补历史（`GD_V3_HISTORY`）；S4 e2e 6/6；S5 账本/门禁登记 |
| `reports/v3-stage2-ab-result-1216.md` | v3（阶段2 A/B） | 集群 400 对 tier5 v3@v1 = **92.3%（369:31）** CI[89.6,94.9] err=0；空对照 45.0%、归属镜像 0% 归属正确；用户拍板**采纳默认开**，`resolveV3History` 改 `!== '0'`，已部署 `2de4d10`（23/23） |
| `reports/v3-default-engine-1216.md` | v3（切默认引擎） | 用户拍板 v3 为默认引擎（`b941e5d`）：DEFAULT_ENGINE=v3 + 前端新用户默认 + worker.unref 防挂起；契约哈希同步、资源 bump `1797420187125`；线上 engineDefault=v3 23/23，e2e 6/6；含 deploy.sh 重启被跳过与隧道假阴性两坑 |
| `reports/v3-stage2-ab-vs-v2-1216.md` | v3（阶段2 对 v2 A/B） | 集群 400 对 tier5 v3@v2 = **90.5%（362:38）** CI[87.6,93.4] z=16.20 p≈5e-59 err=0；归属镜像 v2@v3 12.5% 互补；强度链 v3>v2>v1。过程暴露并修复 dsh-cluster ab 管线三 bug（keeper 缺失/缺局静默/resume 配对错乱，见 `fce98f6`/`c57401f`） |
| `reports/v1-profile-sweep-1216.md` | v1（profile 调参 P1.1） | blockOppLeftMax 1/2/5 各 400 对 tier4 镜像 A/B **全中性**（48.5%/48.75%/49.88% err=0，比分偏离 400:400 证注入生效）→ 默认 3 保留不采纳；profile 旋钮线判**边际收益耗尽**（topK/worlds/maxSteps/本键四证据拼图）；过程实锤 dsh-cluster 两缺陷并修复（D1 队列定时器 unref 静默 exit 吞任务、D2 plannedGames 单位假警报，`f292741`） |
| `reports/v3-a4-bridge-fuse-1217.md` | v3（纳管 A4 + 熔断器） | **A 类 5/5 收口**：桥接契约定性（引擎积木非底座、同步外观不变量、三层回退链冻结）；故障熔断器 `GD_V3_FUSE` 默认开——连续 2 次传输失败快速回退 v2（故障注入实测 6s→9ms）、每 10 次半开探测、纯计数零时钟（确定性 12/12）；单测 278/278、账本 46 条/41 flag、已部署 `ee1ad5e`（23/23 + e2e 6/6 需带 GD_DECIDE_PORT=17101 隧道端口） |

### 2026-12-17 前端架构与手感（Phase 1 / Phase 2）

| 文档 | 覆盖范围 | 要点 |
|---|---|---|
| `reports/phase3c-backlog-1217.md` | 前端 Phase 3C 运营增强剩余三项待办 | 留作 backlog（未启动）：每日头奖（无货币字段/无签到，风险高）、AI 隐形难度（现为显式 5 档可见可改，需跑分，风险高）、轻表情静音（无聊天/表情/音效任何实现）。记录现状证据、缺口、需产品定的事与风险；均卡口径未定非技术问题；`PHASE3C_BACKLOG_1217` |
| `reports/phase3c-achievements-1217.md` | 前端 Phase 3C-1 成就轨+连胜战报 | 三路调研四项现状：唯一数据现成项（对局胜负/名次已落库、stats 已聚合）。纯函数 `computeStreak`（连续头游=连胜，非头游清零）/`computeAchievements`（9 项荣誉成就，零货币）；`/me/stats` 加连胜字段 + 新增 `/me/achievements`；结算浮层连胜战报（`fillResultStreak`，破纪录标记）+ 账户成就轨卡片（进度条/解锁计数）。单测 292/292 + 真机 + 23/23，v=`1797521447672` |
| `reports/phase3b-resume-enhance-1217.md` | 前端 Phase 3B 断点续局增强 | 补齐三场景：B1 服务端 my_active_room 按账号定位在座未结束房（封盘优先）；B2 记忆升级 localStorage + 大厅「继续上次对局」横幅（显式点击 join、paused 复用回执驱动解封）；B3 断线置 connected=false 广播 + 前端离线灰点。不做全员离线自动封盘（避免僵尸封盘房）。单测 287/287 + 真机 + 23/23；HEAD `bc49473` |
| `reports/phase3a-result-replay-1217.md` | 前端 Phase 3A 结算三分流 | 第3期第一梯队：两路调研发现历史复盘已完整可用，仅缺结算页一键复盘入口；publicState 两分支下发 matchId + 结算浮层（通关/未通关）加「复盘本局」复用 openReplay；单测 283/283 + 真机 + 生产 23/23；HEAD `385023a` |
| `reports/frontend-roadmap-1217.md` | **前端五期全局排期（单一来源）** | 据会话 seq 4515 原始提案回填：原则「先观测防误触→架构地基→手感→体系→可选」、五期内容/依赖/工期/风险；状态：第 0/1/2 期已上线、第 3 期（对局体系）与第 4 期（可选增强）未启动；第 3 期依赖（埋点+状态机）已就绪可立项 |
| `reports/phase1-frontend-architecture-plan-1217.md` | 前端 Phase 1 架构地基 | 四块：操作队列+微型store（修 room 广播提前解锁连点竞态）、view-model 收敛（过牌人按 seq 匹配）、规则单一出口（服务端下发权威 playable）、错误码结构化；双路调研坐实「文案本就服务端单一源、真正病根是解锁竞态+label 当主键」；用户确认四块全做；已部署 `e877d83`（23/23） |
| `reports/phase2-frontend-feel-1217.md` | 前端 Phase 2 操作手感（含同日预览修复） | 四项纯前端、零服务端改动：出牌前牌型预览（实时条+playable 可点选）、提示定位、可折叠记牌器、顶栏规则入口；统一 `selectCardsByIds`；门禁 281/281+12/12。**同日两处修复**：21:1x 预览「尚不成牌型」误报（静默拉取权威牌型 + 三态诚实文案，`bd6a4c7`）、22:0x AI 图标移到头像上方 + 记牌器 rank 归一化修复不更新（`71e4993`）；真机 + 23/23，v 终值 `1797515958876`；详见报告 §六/§七。初版部署 `102fa96`（23/23 + 生产冒烟） |

### 2026-12-18 前端稳定性四连修 + 结算/座位/出牌/记牌器优化

| 文档 | 覆盖范围 | 要点 |
|---|---|---|
| `reports/frontend-stability-fixes-1218.md` | 四个线上前端 bug 修复 + 结算浮层瘦身 + 名次徽章遮挡 + 出牌排序/领出文案 + 记牌器精简（用户实测驱动） | ①头像跳动：`renderSeats` 改骨架建一次+局部更新（`3e66079`）；②删「已选牌型」预览提示条，保留提示面板（`9a4656b`）；③刷新续局崩溃：`my_active_room` 轻量坐标误入 `roomState` 致 `renderSeats` 崩，`handleWS` 按 type 分流 + seats 防御（`febbb4f`）；④打牌时左右头像与桌心错位：`align-self:center` 随牌桌高度漂移，改 `margin-top:calc(40vh - 160px)` 锚到桌心，打牌/结算 cy 差 198px→2px（`3848546`）；⑤结算浮层瘦身：删重复「查看规则」、次要按钮并排、padding/行距压缩，卡片 634px→453px（`ce60fa0`）；⑥名次徽章遮挡：删叠在头像右上、与 🤖 角标抢位的 `.rank-badge` 数字圆，名次由下方 rank-tag 表达（`b7c9842`）；⑦出牌排序+领出文案：`orderedCards` 不再复用手牌 `groupHand`（级牌顶格打乱含级牌顺子 `J Q 10 9 8`），改点数降序→`Q J 10 9 8`，四家一致；领出按钮「不能不要」→「轮到你领出」（`2a2b541`）；⑧记牌器精简：隐藏剩 0 的点数，截图场景从 15 档降到 A1/Q1/9×3/8×2 四档（`7706e0c`）。另记暂缓项「左右头像上方黑块」（间歇、5 视口未复现，判 paint 竞态，等复现再修）。纯 public/ 改动，单测292/契约14/L0 16全过，生产 23/23，终版 v=`1797555531112` |

> 细节回原报告查，本表只登记不复制结论全文。

### 2026-12-19 前端界面与操作全面审查 + 全项实施（只审界面/操作，不涉牌技）

| 文档 | 覆盖范围 | 要点 |
|---|---|---|
| `reports/frontend-ui-ux-audit-1219.md` | 界面呈现 + 交互操作全面审查，13 项问题**已分三阶段全部修复上线** | 梳理四视图分区地图、`setButtons` 六态按钮矩阵、pending 串行锁/二次确认/危险操作 confirm 机制。原问题高 4（start/next 未入锁、pass 缺连接检查、无键盘可达性、网络态被重绘擦除）、中 6（顶栏溢出/媒体查询顺序、hint 无 loading、passArm 改选未撤销、矮屏挤压、锚点 vh/dvh、规范散乱）、低 6（热区、级数字号、截断、角标、toast、过期注释/面板焦点）。**实施**：阶段一`1ad5b37`（start/next 入 seq 锁+服务端 ackAction、pass 连接检查、网络态独立节点、hint loading、passArm 统一撤销）；阶段二`dd51ecf`（顶栏窄屏覆盖后置、矮屏 --vvh 预算、锚点 --vvh、键盘可达性、账户面板焦点/Esc）；阶段三`14e2409`（CSS 变量化、热区、字号、截断、角标简化、toast 安全区）。单测294/契约14/L0 16全过，生产 23/23，终版 v=`1797653134098`。 |
| `reports/guizhou-jiangjiu-theme-1219.md` | 贵州酱酒主题化 + 贵酱令「元亨利贞」四款产品呈现（用户拍板「两者都做、逐阶段确认」） | 现状只做视觉皮层（顶栏品牌/牌桌水印/大小王牌面/金色），登录首屏/文案/音动效/换肤空白且 253 处硬编码色。产品口径查证于 HCX DSH 知识库 `work/superb/kb/brand`：`fetch_brand.py` 含「元亨利贞系列」，官网目录注「天窖龙=习令龙」，核心四款=贵酱令·元/亨/利/贞，习令龙3款（天窖龙/天窖喜/天窖令）**不运营、不呈现**（红线注释）。**实施**：`cdfa88f` 主题系统地基（theme.js data-theme+localStorage+防闪烁、语义 token、登录首屏印章+tagline、账户面板主题切换）；`92d44f7` 视觉补全（~40 处残留绿清零、rgba 金改 color-mix、4 个内联 SVG 纹样、资产 423KB→142KB）；`8692137` 四款产品呈现（服务端 `lobby.js` 按房号取模派生 themeName、登录四字方印/大厅徽记/房间徽标/牌桌顶栏产品名、toast 集中品牌化且错误/网络类一字不改）。**部署**：按踩坑#61 git apply 补丁叠加（未 scp），生产 12 脏文件逐 hash 分类保住 server.js/report-funnel 埋点本地态；`dd9b7b7` 登记 theme.js 到 verify_deploy。门禁 294/契约14/L0 16/接线87全过，生产 **25/25 PASS**，终版 v=`1797669488223`。**12-19 深夜补阶段二B（`810b0d5`，用户拍板 C 全做）**：酱酒头像框（金双环+「印」角章）、落牌/头游微动效（复用 `dataset.sig` 加 `.fresh`/`.jj-win`，prefers-reduced-motion 关闭）、`sfx.js` Web Audio 合成三类操作音（落牌/炸弹/头游，零音频文件、默认关、仅 jiangjiu、首次手势解锁）+ `#btn-sfx` 静音开关（themechange 显隐）；红线——只做操作音不碰社交表情（Phase 3C 口径未定）。真机 12/12 PASS、生产 verify_deploy **27/27 PASS**（sfx.js 登记 +2）、未重启服务（纯静态即时生效）。 |
| `reports/ui-rules-refactor-plan-1220.md` | 12-20 规则/积分呈现重构（方案+实施，纯前端零数值改动） | 用户要求全面梳理界面/操作并重构规则与积分呈现，参考 BGA UX 指南（分数/目标可访问但不常显）、Algovate/guandan（牌型三层）、掼蛋王（清爽轻量）、斗地主 GDD（统一信息胶囊）；诊断出「规则面板名不副实（只有积分+网络诊断、无玩法）、三套分数混称、级数弱化、酱酒元素分散」四问题。用户拍板三块全做+酒令口吻+结算按钮左右对调。实施四提交：`947ce45` 规则面板三张 `<details>` 折叠卡（怎么玩/牌型大小/积分说明，牌型用 `.rule-chain` 徽标链）；`a36be12` 结算卡重排（级数前置、酒令标注「账户」、本场战绩/连胜折叠、复盘左下一局右同行）；`a0a1c34` 夺魁局朱红「印」章统一母题；`e92627c` 本场累计正名「本场战绩」。真机全过（级数前置/账户标注/复盘 331px < 下一局 430px 同行/印章生效）、生产 verify_deploy **27/27 PASS**、终版 v=`1797751048000`。经验：按钮「左右对调」需结合场景解读（两者同排+主操作靠右，而非简单交换）。 |
| `reports/theme-ui-polish-1220.md` | 12-20 白天贵酱 UI 精修收官（纯前端，零规则改动） | 承接深夜 3C，三轮提交：`257528a` 音效分级（`sfxCardKind` 分炸弹/大牌型/落牌，新增 `big()` 双音）+ 名次标签深底亮字（jiangjiu 限定，根治黄底黄字）；`0540464` 顶栏精简（隐 AI 摘要、信号并入「?」规则面板，8 项→5 项）+ 默认主题改 jiangjiu（老用户偏好不变）；`ff6991d` 徽章/积分下移对齐队友头顶（共享变量 `--table-top-pad`，短屏同步）+ 音效图标 40→28px 居中于积分表下方（`right:29px`）。真机三轮全过（音效 6/6、三场景、坐标误差≤1px），生产 verify_deploy 各 **27/27 PASS**，终版 v=`1797741488000`。经验：amend 改 hash 补丁要重算、「居中」先确认参照系、对齐用共享变量、账户面板验证须注入 token、init script 桩会被页面脚本覆盖。 |
| `reports/phase3c-economy-emote-1220.md` | 12-20 Phase 3C：酒令分经济 + 主题化轻表情（用户逐项拍板：①做经济、②暂缓、③做且兼容主题） | **① 酒令分经济（`8dbfa4c`）**：用户否决「纯荣誉」方案，要求做货币体系（登录送/打牌消耗/可赢可输），选「押注回本不卡死」折中。两套积分严格隔离——对局分（零和 +3/+1/−1/−3，只算升级）与酒令分（账户余额）分字段分函数。规则：每日首次登录 +20（服务端 UTC+8 日期串判重防改设备）、每局押 10（头游净+10/二游净0/三四净−10）、赊账下限 −50 不卡死。落点：db.js 迁移 2 列、新增 `economy.js`（dailyLoginReward/settleJiuling/getJiuling）、auth.js 4 入口统一 grant、account.js + `/me/economy`、ws.js recordMatch 结算、lobby.js publicState 带 myJiuling（按本人过滤）、前端账户卡片+结算行主题化（jiangjiu 酒令🍶/classic 积分🎴）、economy.test.js 5 项。**③ 主题化轻表情（`64bf8ef`）**：6 枚固定友好表情（举杯/赞/鼓掌/思考/加油/多谢），服务端只认 code、前端按 `data-theme` 映射 emoji（jiangjiu 加油=🏆/classic=💪，主题零规则耦合）；默认静音（接收方偏好独立键，静音≠禁发）；限流同表情 3s+每局 10 条+仅牌局进行中；气泡锚座位头像 2.4s；WS `case 'emote'` + 纯判定 `emoteAllowed`（ws.test.js 4 项）。真机①6/6、③12/12 PASS（抓到并修复 classic 主题表情不刷新的 bug）；单测 299/299、L0 16/16。**部署发现公网 app.js 被 CDN 长缓存**（8 处 `?v=` 未变），bump `1797669488223→1797695999896` 后公网新版本号+7 处 emote 逻辑生效；生产两次 verify_deploy 均 **27/27 PASS**，重启前 roomsActive=5==suspendedRooms=5。 |

> 细节回原报告查，本表只登记不复制结论全文。

### 集群（dsh-cluster）

| 文档 | 覆盖范围 | 要点 |
|---|---|---|
| `reports/cluster-declarative-config.md` | B1~B3 声明驱动 | dsh.cluster.json 生成物、--control/--selfcheck 分离、runner=experiment、400 对逐位一致 |
| `reports/cluster-operations-and-gen.md` | B4 + collect 修复 | 调用点切换、跨机 gen 收敛、collect 三修（护栏/真并行/产物清理） |

### 总入口

- `reports/FINAL-REPORT.md` — 整个掼蛋×集群模块化重构的收官总报告（路径、验证、清理、落纸）。

## 原报告纠错块（合并时完整搬运，勿丢）

1. L1-1 时钟修复与三轴框架合并为一个提交 `57befe5`。
2. L1-4 报告 §3「未改 P-1 内核」是错的：实际改了 `ai.js`/`ai_mcts.js`（`f83a7b1`）。
3. L1-4 报告 §5「用户裁决先只填 conservative」查无出处：实为数据自主判定。
4. 40 局 52.5% FAIL 是种子批次偏斜（同批旧行为 55.0% 也 FAIL，120 局新行为 40.8% PASS）。
5. 部署曾出事故：报告写「prod 全绿」但服务没重启——见踩坑记录 16。
6. replay() 内 newGame() 重置 RNG，须 replay 后再 setRng（踩坑 9）。
7. 首版 v4 case 报告因用旧回放快照作废，以有效版为准。

## 证据链说明

- 原 60 篇阶段报告按用户授权合并后删除；删除前备份 `/tmp/guandan-reports-backup-20261209-2242.tgz`。
- `data-samples/`（真人采集样本）是 conservative 填值与 v4 否决的证据链核心，永久保留。
- `runs/events.jsonl`（集群事件流）是 gen/B 阶段验证的审计证据，保留。
