# 掼蛋 AI 工程 · 文档总索引

> 本文件是整套文档的**唯一入口**。新会话/新同事先读这里，再按需要跳到分册。
> 最后更新：2026-12-18（1218 P0 收官 + 三件事落地；下午收官唯一入口见 `guandan/reports/v3-trio-wrap-1218.md`，本地总索引见 `guandan/reports/INDEX.md`）。历史 HEAD 快照见下方「一句话现状」各日期段。
> 三轴/HEAD/下一步的**现状快照只在本文件指向的单一来源维护**（`L1-HANDOFF.md` §7 与 `guanlan-03-axes.md`），
> 本索引不改也不复述状态；历史阶段结论见下方分册与报告索引。

## 一、文档地图（按读者需求选读）

| 我想知道… | 读哪篇 |
|---|---|
| 整个工程怎么规划、为什么这样分层 | [01 总纲：四层架构与三轴解耦](guanlan-01-charter.md) |
| L0 共享基座有哪些能力、怎么用、门禁怎么跑 | [02 基座手册](guanlan-02-foundation.md) |
| 智力/引擎/风格三轴各自做到哪、什么结论 | [03 三轴工程档案](guanlan-03-axes.md) |
| 怎么部署、双端同 hash、集群跑分、测试隔离 | [04 平台运维手册](guanlan-04-platform.md) |
| 踩过什么坑、哪些方法论可复用 | [05 方法论与踩坑录](guanlan-05-lessons.md) |
| 19 份阶段报告讲了什么、结论一句话 | [06 阶段报告索引](guanlan-06-reports.md) |
| MCTS 到底怎么运作、世界采样/收益/踩坑/两引擎注入 | [08 MCTS 讲透](guanlan-08-mcts.md) |
| 1215-1216 全层修复原始报告（L1 信念层重构 / MCTS 方案 A 收尾） | [L1 信念层重构](../reports/l1-belief-refactor-1215.md)、[MCTS 方案 A 收尾](../reports/mcts-planA-closeout-1216.md)（全文在 `reports/`，共 29 份，索引见 06） |
| 马上要动手，最关键的红线是什么 | [施工交接卡](L1-HANDOFF.md)（门禁/部署/红线，新会话必读） |
| **12-18 最新：P0 收官 + 三件事落地 + 72.1% 口径修正** | **下午收官唯一入口 `guandan/reports/v3-trio-wrap-1218.md`**（Joplin：[掼蛋 v3 下午收官](:/e124b7017d9c4844aa8674fe25ed3cd3)）；本地 43 篇报告索引见 `guandan/reports/INDEX.md` |

## 二、文档分层原则

- **总纲 / 手册**（01、02、04）：写「是什么、为什么、规则」，半年后仍成立，不随阶段变。
- **工程档案**（03）：写「做到哪、结论是什么」，带日期与 HEAD，阶段推进时更新。
- **方法论**（05）：写「踩了什么坑、怎么避」，跨项目可复用，最有长期价值。
- **报告索引**（06）：25 份原始报告逐一登记，正文不重复——历史细节回原报告查。
- **现状快照单一来源**：当前 HEAD / 三轴状态 / 下一步只在 `L1-HANDOFF.md` §七 与 `guanlan-03-axes.md` 维护；
  其余文档（含总纲、档案）只写指向，不复制快照——避免多处更新滞后（2026-12-07 清理时立）。

## 三、权威口径（单一来源，不要复制）

| 主题 | 权威文件 | 说明 |
|---|---|---|
| 治理规则 / 铁律 / 保护级别 | `guandan-l0-governance.md` | 规则来源；§九=风格语义，§十=L1-4 定档，§十一=实验开关准入与退役规范（含活跃清单） |
| 施工交接 / 门禁命令 / 部署 | `L1-HANDOFF.md` | 操作版；与治理冲突时以治理为准 |
| L1 技术细节 / 采集数据 | `guandan-l1-archive.md` | 档案；含踩坑 1–10 |
| 基线权威值 | `baseline.json` | 45.7%±5，禁止改 |
| 基线历史 | `baseline-trend.jsonl` | 只追加，不改写 |

## 四、Joplin 镜像

体系文档同步在 Joplin 笔记本 `programer/掼蛋AI工程`（本机 proot 为源，云端为镜像）。
本地源文件在 `muse-games/docs/`，改完用 `md2note sync` 发布，再 `ssh tc "joplin sync"`。
旧笔记（散在 ops/joplinai/programer/游戏娱乐）已迁入同一笔记本统一归档，
共 18 篇（7 篇新体系 + 施工交接卡 + 10 篇历史）。25 份阶段报告 + L3 三份产出归档在 `guandan/reports/`。

## 四点五、已否决的方向（别重复立项）

| 方向 | 判定 | 依据 |
|---|---|---|
| 第三引擎 v4（case/反事实） | **否决**（2026-12-07） | 真人样本全特征重复率 5.5% vs 30% 门槛；结构性障碍非样本不足。**注：此否决仅限 v4 case 方向，不适用于 2026-12-15 上线的 v3 潜渊（guandan-rl 学习型，新方向）** |
| v3net（神经网络） | **判死**（R2 重构） | registry 注销，仅存 `legacy/pre-genesis` tag |

详见 `reports/game-platform-and-delivery.md`。

## 五、一句话现状（2026-12-10）

四层架构 L0 已收官、L1 三轴通道全线打通并**主体收官**；conservative 已用两批独立真人样本
（362 + 382 = 744 条）交叉验证，`{bombFloor:0.8, noise:0.16}` 维持不变；aggressive 仍空（拒绝猜值）。
线上行为受控变更仅 conservative 一处。P1 贡还策略已上移 L0（契约 14/14）；跨机跑分已切到
公用件 `dsh-cluster`（v1/v2 双验证逐位一致，`--cluster-bin legacy` 可回退）。
**引擎解耦重构已完成（2026-12-10）**：契约缩至 14 项只锁基础设施（原底座 10 + foundation 客观能力 4），
v1/v2 引擎文件全部移出契约、由引擎自有 A/B 门禁负责，遵循「底座归底座、引擎独立发展、门禁只锁基础设施」。
客观函数哈希 `99ee94df…` 一致、determinism 12/12 + 30 组一致、`npm test:full` exit 0、契约 14/14、模块 16/16、experiments 门禁通过。
《架构审计》（guanlan-07）逐条落实中：第 1 件 JWT 生产 secret 启动校验已落地（`check_deploy_safety.mjs` 5/5）。
**两引擎彻底解耦已完成并上线（2026-12-11，HEAD d7ed1e2）**：v2 自己的决策核心已落地——
`engines/v2/base.js` 自有启发式底座 + `engines/shared/mcts.js` 共享搜索（tier≥4 默认注入），
`engines/v1/compat.js` 临时桥已删，v2 零 v1 决策依赖。强度链：纯底座 45.6% → 注入 MCTS 53.4%
（相对底座），合成 vs v1 约 48.6%；速度代价约 4.7×。生产已 pull 到 d7ed1e2、端到端 20/20。
MCTS 全解见 [08 MCTS 讲透](guanlan-08-mcts.md)。若要做 aggressive，需刻意激进打法样本另做采集。
**v3 潜渊（guandan-rl 学习型引擎，2026-12-15 上线）**：上线后首次 400 对 A/B 为 44.8%（p=0.036），
根因是 `set_view` 每步把 played/history 清零、模型只看到「空历史」；**阶段2（2026-12-16）把
`game.history` 喂进 RL 后 400 对 A/B = 92.3%（369:31，CI[89.6,94.9]）**，
`GD_V3_HISTORY` **采纳为默认开**（`=0` 显式关闭），已部署生产 `2de4d10`。
对 v2 400 对 = **90.5%（362:38）**（`reports/v3-stage2-ab-vs-v2-1216.md`），强度链 v3>v2>v1。
**2026-12-16 用户拍板切 v3 为默认引擎**（engineDefault=v3，已部署 `b941e5d`；老用户 localStorage 选择保持）。现状与判定以单一来源 `guanlan-03-axes.md` §二 与 `L1-HANDOFF.md` §7 为准。
详见 [v3-stage2-ab-result-1216.md](../reports/v3-stage2-ab-result-1216.md)、
[v3-stage2-ab-vs-v2-1216.md](../reports/v3-stage2-ab-vs-v2-1216.md)、
[v3-stage2-history-1216.md](../reports/v3-stage2-history-1216.md) 与 [v3-ab-final-1215.md](../reports/v3-ab-final-1215.md)。

**2026-12-29（A3/A4 + C4 真贡还重测 + C1 真 ON/OFF 复核 + C4 生产默认开）**：A3 `sanitizeMove` 领出 pass/歧义候选恢复与 A4 输入边界护栏已上线（`3a81a75`）。C4 `GD_V3_TRIBUTE_REUSE` 与 C1 `GD_V3_L0_POST` 原为 module-load 常量（同进程切 env 无效的死开关），均改 `per-decision`；对打台 `arena_core.runGame` 增 `opts.withTribute` 经 seeding 局产生 `lastResult` 真进 `PHASE.TRIBUTE`，`ab_collide` 移除 `readTiming` 硬覆写恢复 H6 防线，dsh-cluster `048eace` 支持同引擎镜像 `A@A` 声明预检。两轮 7 节点集群 400 对 / 800 局 `v3@v3` tier5 真 ON/OFF 复核（50 段 0 缺口 0 重叠 err=0）：C4 真贡还 412:388 = **51.5%**（CI95[48.04,54.95]）统计中性；C1 394:406 = **49.25%**（CI95[45.80,52.71]）中性略负，旧 89.75%（718:82）是 `v3@v2` 无 OFF 臂而非开关证据。用户按「还得好对整体牌局有助益、效应不会明显」决定 **C4 生产默认开并部署**（`57dcb9c`，`!== '0'`、`=0` 显式关，verify_deploy 27/27 PASS）；C1 生产默认开维持待用户决定。详见 [C4 有效重测](../reports/c4-tribute-ab-reeval-20261229.md)、[C1 真 ON/OFF 复核](../reports/c1-l0-post-onoff-reeval-20261229.md) 与单一来源 [L0 治理表](guandan-l0-governance.md) §十。
**新近真人对局复盘（2026-12-29 晚，m110–146 / 2181 AI 决策）**：C4 生产开后 AI 还贡送「2」从 10/11=91% 降至 **0/10=0%**、平均还牌点数 13.91→6.80、10/10 吻合 `chooseReturn` 敌我双模式，是明确的机制级改善（胜率仍与 400 对镜像 A/B 中性一致）；C1 P0/P1/P2 护栏零失误。仍存 E5 非收官过炸弹 0.92%（6/652）、E3 临门不顶 0.61%（4/652）、非炸压队友 0.61%（4/652）；首选优化候选为 E5 过炸弹抑制（新 flag + 回放切片 + 400 对 A/B），其次观测埋点与 E3 策略切片。详见 [真人对局复盘与优化候选](../reports/realgame-audit-20261229.md)。**E5 过炸弹抑制（P0）**已实现为新 per-decision flag `GD_V3_OVERBOMB_SUPPRESS`（`9a3a97a`，默认关未部署），真实回放切片 7/39 非收官炸弹被替换为非炸（含 4 个已核实浪费案例），400 对 `v3@v3` 真 ON/OFF 镜像 A/B **383:417=47.9%**（CI95[44.43,51.34]，err=0）统计中性略负、未达正向门槛，维持默认关不部署，结论见 [E5 A/B 结果](../reports/e5-overbomb-suppress-ab-20261230.md)（计划见 [E5 A/B 计划](../reports/e5-overbomb-suppress-plan-20261229.md)）。**P3 生产可观测性**（`88eb750`，纯观测零决策变化）：`decision_context.meta` 增 `v3L0Post` 标签与 `tributeSource`（shared-tribute-strategy / aiTributeCard-fallback），便于后续真人对局直接归因。
**新近真人对局复盘（2027-01-03，m147–164 / 18 场 / 1098 AI 决策）**：P3 埋点首度落库（tributeSource 36/36 完整、v3L0Post 4 条 no-lead-bomb 与回放一致、v3Fallback 5 条 sanitize）；C4 还贡不再送 2（0/19，19/19 吻合 chooseReturn 双模式）；C1 P0/P1/P2 零失误；仍存 E5 0.36%（4/1098，维持默认关）、E3 临门 15/44、**partnerSteal 非炸压队友 15 例=1.37%（当前最大可做）**、sanitize 误拒领出对子 2 例；AI 队胜 14/18=77.8%（小样本不显著）。详见 [真人对局复盘 0103](../reports/realgame-audit-20270103.md)。 **P1 非炸压队友抑制**已实现（`GD_V3_STEAL_PARTNER_SUPPRESS`，per-decision，默认 `'0'` 关；7/7 回放切片改 pass；HCX 同 bundle 40 对归属自检通过（互补 95.0%、探针 1697/1713）；400 对 `v3@v3` 真 ON/OFF A/B **390:410=48.8%**（CI95[45.30,52.21]，err=0）统计中性略负、未达正向门槛，维持默认关不部署，结论 [P1 A/B 结果](../reports/p1-steal-partner-suppress-ab-20270103.md)（计划 [P1 A/B 计划](../reports/p1-steal-partner-suppress-plan-20270103.md)））。 **sanitize 误拒观测**（2027-01-03）：`sanitizeMove` 4 类拒绝原因带 `rejectKind`（malformed/empty-cards/card-map/pass-on-lead/unidentified/cannot-beat/identify-throw），回退时写入 `decision_context.meta.v3SanitizeReject`（仅 sanitize 回退时），纯观测、决策逐字节不变；用于定位 audit 中 2 例合法领出对子被拒。

**2026-12-18（P0 收官 + 三件事）**：P0「残局持炸弹不顶牌」一手走完兜底 `GD_FINISH_GUARD` 已上线（46 副 A/B 52.17% 不劣化），根因是模型无「拦头游」价值概念；训练（方案甲）用户暂缓、临门护栏 `GD_ENDGAME_BLOCK`（方案乙）双机 A/B 不达标已否（默认 0）。下午三路调研（持炸空卖/队友掉队/其他方向）后落地三件事并全部上线：①熔断可观测性（health.v3Fuse + meta 标记，commit `d06896c`）；②v3 下隐藏无效档位/风格选项（commit `e03a032`）；③埋点核实已正常 + 修漏斗脚本口径（commit `e51babc`）。**口径修正**：此前「AI 队伍胜率 72.1%」实为真人未拿头游（winnerSeat!=0，106/147），纯 AI 搭档口径仅 47.6%，对外必附脚注。完整收官见 `guandan/reports/v3-trio-wrap-1218.md`（已上传 Joplin，见上方深链）。
