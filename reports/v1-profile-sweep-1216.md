# v1 MCTS profile 调参扫描：blockOppLeftMax（2026-12-16）

> 状态：**已完成**。三候选 400 对 tier4 镜像 A/B 全部出数，**全部 inconclusive（中性）**：默认 3 保留、不采纳、不部署。
> 结论：v1 的 `blockOppLeftMax` 在 1/2/5 三向梯度上无棋力信号，与 topK=5 附近无梯度、worlds 12 中性等历史证据一致——
> profile 旋钮微调的空间进一步收窄（详见 §五）。

## 一、背景

- 用户 2026-12-16 08:05 CST 定调：「先把工具底盘打扎实，然后优化三个引擎，尤其第三个（v3）」——阶段顺序 = 工具底盘 → 三引擎优化（重点 v3）。见 `reports/mcts-optimization-roadmap-1216.md` §五点五。
- 工具底盘已完成：profile sweep 工具（`tools/profile_sweep.mjs` + `tools/PROFILE_SWEEP.md`）、注入钩子、集群传输修复均落地并验收（`reports/tooling-foundation-closeout-1216.md`、`reports/profile-sweep-fix-closeout-1216.md`）。
- **profile 性格经 env 注入钩子覆盖，不改 L0 底座**：v1 的 `GD_MCTS_PROFILE_V1` env（JSON 串）在 `resolveV1Profile(env)` 读入冻结 profile 前做 schema 归一化覆盖，无 env 则逐字节等价返回默认。引擎性格（payoff 六权 / rolloutPolicy / blockOppLeftMax / topK）已上移到各引擎冻结 profile，shared/mcts.js 为纯客观算法积木；本实验只经 env 覆盖 profile 值，**不动 L0 契约文件、不改默认路径**。符合「解耦积木：底座共享、性格独立」架构（见 roadmap §一、§五点五）。
- 本实验是 roadmap §五 P1 第 1 项「v1/v2 各调 MCTS_PROFILE（最低垂果实）」的具体执行：`blockOppLeftMax` 从未经独立扫描，历史旁证 `topK 3 负 / 7 中性` 暗示 5 附近有梯度（roadmap §五 P1.1）。

## 二、实验设计

| 项 | 值 |
|---|---|
| 实验键 | `blockOppLeftMax`（MCTS 硬规则「对手剩余 ≤N 必压」阈值） |
| 默认值（对照组 baseline） | **3**（OFF 臂不写 env = 冻结默认 profile） |
| 候选值（ON 臂） | **1 / 2 / 5**（各与默认 3 做一次独立镜像 A/B） |
| 引擎 / 档位 | v1 / **tier4**（profile 只在 MCTS 档 tier4/5 生效，tier<4 fail-fast） |
| 样本 | 每候选 **400 对镜像 = 800 局**（mirror-seed，per-decision 读 env），七节点集群 |
| 注入 flag | `GD_MCTS_PROFILE_V1`，ON 臂 `--on '{"blockOppLeftMax":<值>}'` |
| spec | `profile-sweep-v1`（临时派生、不落盘；归属自检/probe 强制开启） |
| 命令形态 | `node tools/profile_sweep.mjs --engine v1 --key blockOppLeftMax --values 1,2,5 --games 400 --tier 4 --cluster --spec profile-sweep-v1` |
| 统计口径 | `rate = highWin/(highWin+lowWin)`；95%CI = `rate ± 1.96·√(0.25/N)`，N=2×games=800 |

**判据（三段式，与账本门槛逐字一致）**：

- **正向 positive**：`rate >= 0.53` 且 `ciLow > 0.50`
- **负向 negative**：`rate <= 0.47` 且 `ciHigh < 0.50`
- **其余 inconclusive**（中性）：保持默认不动棋力

## 三、前置门禁（已通过）

跑 400 对前先证注入/传输/集群链路真实生效——同工具同链路、**60 对 topK=1 tier4**：得 **44.17%（53:67）**，err=0，非空对照（若钩子失效或 JSON 传输失败会恒 50%）。

- 命令：`node tools/profile_sweep.mjs --engine v1 --key topK --values 1 --games 60 --tier 4 --cluster`
- 实测：53:67 = 44.2%，CI[35.2%, 53.1%] 跨 50 → verdict=inconclusive（**门禁目的为证链路，非棋力结论**，样本不足以断言）。
- 实测时间：该修复后门禁跑批于 2026-12-16 09:5x CST 完成并提交（`95d404e` 09:59 落纸）；同规格 60 对 / 7 节点集群参考耗时 ~241s（见 probe 报告 §3b），本轮精确秒数以主控原始日志为准（**待主控确认**）。
- 证据：`reports/profile-sweep-fix-closeout-1216.md` §四。三层缺陷（tier3 不读 profile / rankFirst 决策不敏感 / 集群 shell-quoting + JSON 传输）均修复闭合；本地同键 40 对 38.8%（31:49）方向一致。

## 四、结果表（2026-12-16 19:50–21:04 CST 实测，7 节点集群）

| value（候选） | 比分(局) | rate | 95% CI | verdict | games | err |
|---|---|---|---|---|---|---|
| 1（默认 3） | 388:412 | 48.5% | [45.2, 51.9] | **inconclusive** | 800 | 0 |
| 2（默认 3） | 390:410 | 48.75% | [45.3, 52.2] | **inconclusive** | 800 | 0 |
| 5（默认 3） | 399:401 | 49.88% | [46.4, 53.3] | **inconclusive** | 800 | 0 |

原始 JSON（`/tmp/v1-sweep/blockOppLeftMax-400.jsonl`，=1 行为直跑 cluster 后按同口径手工换算）：

```json
{"key":"blockOppLeftMax","value":2,"rate":0.4875,"ciLow":0.452852,"ciHigh":0.522148,"verdict":"inconclusive","games":800,"highWin":390,"lowWin":410,"errs":0}
{"key":"blockOppLeftMax","value":5,"rate":0.49875,"ciLow":0.464102,"ciHigh":0.533398,"verdict":"inconclusive","games":800,"highWin":399,"lowWin":401,"errs":0}
```

=1 原始输出（直跑 cluster，2026-12-16 21:04）：`开启方胜率: 48.5% (388:412) err=0`。

**注入生效实证**：三候选比分全部偏离精确 400:400（=5 偏 2 局、=1/=2 偏 20+ 局）——
若 env 钩子失效必然恒 400:400 空对照，故 ON 臂确实被改、结果可信。
=1 首跑被 cluster 缺陷静默吞掉后重跑回收（见 §六）；=2/=5 的 task.end 记 `status=incomplete`
同样是同一单位换算缺陷的假警报（doneGames 按"对"计 400 vs plannedGames 按"局"计 800），
实际 800 局全部产出、giveupChunks=0。

## 五、结论与建议

**三候选全部 inconclusive（中性）→ 保持默认 3，不采纳、不部署、不登记新 flag。**

- =1（放宽必压阈值）48.5%、=2 48.75%、=5（收紧）49.88%——CI 全部跨 50%，
  无任何方向的趋势（三值分散在 [1,5] 两端与中间偏移，速率差 ≤1.4 个百分点，
  远小于 ±3.46 的 CI 半宽）。`blockOppLeftMax` 的梯度即使在 [1,5] 全域上也是平的。
- 这与既有证据拼图一致：topK 3 负/5 稳/7 中性（峰在 5）、worlds 12 中性、
  maxSteps 40 已采纳后再无正向旋钮——**v1/v2 共享初值的 profile 空间大概率已到局部最优**，
  「旋钮微调」这条线（roadmap P1.1）至此可判**边际收益耗尽**。
- **对下一阶段的含义**：v1/v2 的剩余提升空间不在 profile 阈值类旋钮，而在
  roadmap P3 的 v3 纳管 B 类（RL 侧结构性改进）或更大粒度的搜索改动。
  profile-override-v1/v2 两 flag 保留为工具底盘（pairing=none），生产不动。

**收口动作（本批）**：默认路径零改动（env 钩子本就默认逐字节等价）；无需 A/B 采纳流程；
账本 45 条 / 权威 40 flag 不变；muse-games 无代码改动（本报告为唯一新增文件）。

## 五点五、过程缺陷记录（本批实测暴露，移交 dsh-cluster 修复）

| # | 缺陷 | 现象 | 根因 | 影响 |
|---|---|---|---|---|
| D1 | **队列定时器全部 unref → 进程静默 exit 0** | =1 首跑约 10.5 分钟后无汇总、无 task.end、exit 0，sweep 收到空 stdout 记 `error:"no N1 in cluster output"`，400 对算力静默丢失 | `lib/queue.mjs:143/274` 的 loadCheck 等待与 settling 轮询定时器均 `unref()`；全员过载等待且无活跃 SSH 句柄时事件循环清空、进程自然退出 | 已实锤发生 2 次（=1 首跑 + 60 对门禁首跑）；重跑均完整出数，未污染结果 |
| D2 | **plannedGames 单位换算错 → 必然假警报 incomplete** | 三次 400 对任务 task.end 全记 `status=incomplete`（plannedGames=800 vs doneGames=400），日志打「未跑满、缺 400 局」 | `bin/cluster.mjs:825` `plannedGames = GAMES * unit`（按局计），而 `doneGames` 在 ab 任务按「对」计（`runOneChunk` 里 `r.doneGames = games/unit`） | 完整样本被误标 incomplete，日志误导；resume 判定也被带偏 |

两缺陷均在 dsh-cluster 侧修复（queue 定时器持活 + plannedGames 口径统一），见 dsh-cluster 仓库后续提交。

## 六、证据锚点

- 工具与登记：`tools/PROFILE_SWEEP.md`（CLI/判据/登记流程/铁律）、`tools/profile_sweep.mjs`。
- 路线定位：`reports/mcts-optimization-roadmap-1216.md` §五 P1 第 1 项 / §五点五用户定调。
- 底盘修复与门禁：`reports/profile-sweep-fix-closeout-1216.md`（§四 44.2% 集群出真数）、探路 `reports/profile-sweep-probe-1216.md`。
- 工具底盘收尾：`reports/tooling-foundation-closeout-1216.md`。
- 双端同步 / 部署流程范例：`reports/v3-default-engine-1216.md`（§二改动表、§三验证、§四 deploy.sh 重启坑）。

## 七、实测过程与耗时（记录）

| 步骤 | 时间(CST) | 内容 |
|---|---|---|
| 门禁 60 对 topK=1 | 19:50–19:54 | 44.17%(53:67) err=0,非空对照,链路验证通过 |
| =1 首跑 | 19:56–20:06 | 被缺陷 D1 静默吞掉(44 分片完成后 exit 0,无汇总) |
| =2 | 20:13–20:28 | 390:410,err=0,892s |
| =5 | 20:31–20:42 | 399:401,err=0,603s |
| =1 重跑(直跑 cluster) | 20:50–21:04 | 388:412,err=0,791s |

节点全程在线(7/7),腾讯云 TC/Win 频繁触发运行中过载让路(负载 1.6–2.6×),
HCX 拖慢但无掉线;无 giveup 段。耗时与 probe 报告预估一致(tier4 单候选 10–30 分钟)。
