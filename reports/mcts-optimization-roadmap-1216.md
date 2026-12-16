# MCTS 与搜索层优化路线图（2026-12-16 · 三路只读调研汇总）

> 用户选定方向「MCTS 与搜索层」。本次只调研、不改代码。三会话（opt-strength / opt-mcts-algo / opt-arch）独立取证后由主控汇总。本文是下一阶段开工的**单一来源**。

## 一、结论先行

1. **MCTS 已完成结构解耦**：方案 A 把 4 处引擎性格（payoff 六权、rolloutPolicy、blockOppLeftMax、topK）上移到 `DEFAULT_MCTS_PROFILE`，v1/v2 各持冻结 profile、默认逐字节等价。shared/mcts.js 现为纯客观算法积木，无反向依赖、无循环依赖（P-3 引擎积木，不在 L0 契约）。

> **用户总纲补充（2026-12-16）**：v3 潜渊虽是派送（外包）代码，也必须像 v1/v2 一样纳入既有体系——复用底座、共享模块。**独立的是性格/策略，底座与公共设施必须共享**。这条与"三引擎独立发展"并不矛盾：解耦的是"怎么想"（各引擎性格），共享的是"用什么工具想"（L0 客观底座 + 共享模块）。v3 纳管方案另开评估（reports 后续 + v3-integrate 会话）。
2. **旋钮微调已到边际尽头**：ABCD 四阶段中 A 完成、B 收尾——唯一正向旋钮 `maxSteps 80→40` 已采纳；topK<5 负向、topK>7 中性、worlds 12 中性、timeBudget 有意空白；C（风格进 rollout）49.4% 中性退役、D 各积木中性/负向退役。**别再重跑这些**。
3. **两个 P1 中性是预期内的**：PASS_SAME_WORLD 修统计口径自洽、FIXED_BUDGET 修可复现性，都不必然改变棋力，用胜率 A/B 衡量本就不敏感。
4. **本轮最重要的新发现——生产确实在墙钟预算路径上**：生产 systemd drop-in 设 `GD_MCTS_TIME_BUDGET=2000`（正数）+ `GD_V2_WORLDS=12`。故 P1-1 的确定性 bug（同 seed 跨负载采样世界数漂移）在生产**真实触发**，不是 no-op。它影响可复现性/复盘一致性，而非棋力。
5. **剩余空间转向**：profile 各自调参（最低垂果实）、候选质量/热路径缓存、结构健壮性（schema/测试/死代码）。真正要动棋力都得默认关 flag + ≥400 对镜像 A/B。

## 二、生产现状核实（主控 SSH 只读，2026-12-16 07:4x CST）

`sudo systemctl cat muse-games` + `/proc/<MainPID>/environ` 一致确认：

| 环境项 | 生产值 | 影响 |
|---|---|---|
| `GD_MCTS_TIME_BUDGET` | **2000** | 墙钟预算生效 → P1-1 确定性 bug 真实触发；flag `GD_MCTS_FIXED_BUDGET` 目前关 |
| `GD_V2_WORLDS` | **12** | 代码默认 25 被覆盖；止血值，B 阶段 A/B 46.8% 中性偏弱不显著 |
| `GD_CAPTURE_STYLE/FILE` | 1 / style-capture.jsonl | 风格采样在线，非实验分支 |
| `NODE_ENV` / `PORT` | production / 7001 | — |

> 注意：历史报告 `mcts-time-budget-1212.md` 曾记为「生产设 2000ms drop-in」，一度与「生产默认 Infinity」口径冲突。本次实测坐实 drop-in 仍在，`P1-1 flag 是 no-op` 的说法对生产**不成立**。

## 三、三引擎棋力现状（最近一次证据）

| 引擎 | 现状 | 关键数据 | 优化候选 |
|---|---|---|---|
| v1 磐石 | 默认/线上，最强稳定 | 权威基线 45.7%±5；方案A后 120 对 45.0%；maxSteps 旧80=45.5% p=0.0121 → 新40 约 54.5% | 单独调 `V1_MCTS_PROFILE`；seed 已按真实档位收敛（GD_SEED_TIER=3 中性） |
| v2 谋定 | 实验，近似但略弱、慢约 4.7× | 纯底座 vs 借v1 = 45.6% p=0.013 弱；+MCTS 相对底座 53.4% p=0.056；合成≈48.6%；COMPO 负/ROLE 中性 | 调 `V2_MCTS_PROFILE`；estimateHands 缓存提速（未立项）；MLBEL 方向核对；两 P1 补 v2 独立 A/B |
| v3 潜渊 | 保留但不建议启用 | 400 对 44.8% p=0.036 显著弱于 v1；让权补丁 37% 已撤；自述对规则对手 91% 不可比 | 阶段2 喂真实历史给 RL（根治根因，工作量大）；去留待拍板；无 profile 空间（走 Python） |

## 四、已证伪 / 不推荐（避免重复劳动）

- **Q 网络替代 rollout**：130ms/次 vs 手写 tier2 0.35ms/次，慢约 370 倍，架构判死（value-net-mcts-infeasible-1215.md）。
- **旋钮重扫**：topK 3/5/7（5 最稳）、maxSteps 40（已采纳）、worlds 12、timeBudget 棋力、GD_V2_TEMPO/TOPGUARD（50.0% 中性）、GD_MCTS_BLOCK_AT（49.6% 中性退役）、GD_STYLE_ROLLOUT（49.4% 中性退役）、GD_MCTS_TRIBUTE_PINS（50.0% 中性）、GD_BELIEF_ESS（51.4% 中性）等，均有 A/B 结论，除非场景口径变化否则不重跑。
- **C 风格进 rollout**：49.4% 中性退役；aggressive 风格是空占位，禁止猜值。
- **EG2 对抗解 38.8% 负向、COMPO -8~-9 负、GD_FIX_YIELD_BOMB 46.1% 负、GD_BOMB_TIMING 45.4% 负**，均坐实。
- **候选排序器**（×100 pairwise 无信号、大项目）、v4 case/反事实（重复率 5.5%<30% 门槛）、rollout 状态缓存（状态分叉收益低）不在本轮。

## 五、优化候选（下一阶段可选，按优先级）

### P0 · 结构健壮性（零行为变化，免 A/B，铁律15）
低风险、无棋力影响，纯结构性改动，附 deepEqual/快照证据即可：

1. **profile schema 校验**：新增 `engines/shared/mcts_profile_schema.js`，`resolveProfile` 接入；非法值（rolloutPolicy 非法串、topK 负数/非整数、payoff NaN）由静默接受改为回退默认/告警。当前 `resolveProfile`（mcts.js:53-61）只做已知键浅合并。
2. **补测试缺口**：profile schema 校验、topK 真反证（现有测试候选仅 4 个、topK=2 不改结果）、rolloutPolicy 反证（4 参数中唯一无"改值→行为变"证明）、单元级确定性契约（现仅靠 check_determinism 端到端 12 组）、默认一致性锁定（rollout 签名默认 80 vs mctsRank/evalPass 默认 40）。
3. **清死代码/统一机制默认**：删未用的 `setRng` import（:16）、`oppLeft+void` 死代码（:398/407）；把 `??50`/`??40`/`??20261130`/`-1000` 提到内部 DEFAULTS 表并标注「机制非性格」。
4. **env knob 集中**：4 个 env 直读（LEAD_TOPK:118 / PASS_SAME_WORLD:133 / TIME_BUDGET:231 / FIXED_BUDGET:256）集中为 `resolveEnvConfig()`，允许 opts.env 覆盖，免子进程隔离测试。
5. **函数级可插拔插槽**：payoff/rollout/pass 评估升级为 `opts.payoffFn/rolloutFn/passEvaluator`（默认=现函数），为将来各引擎自定义评价留口。

### P1 · 棋力（必须默认关 flag + ≥400 对镜像 A/B，先登记账本/集群透传）
1. **v1/v2 各调 MCTS_PROFILE**（最低垂果实）：方案 A 已铺路、默认逐字节等价、可独立归因；初值相同且从未各自调过。payoff 六子键（rankFirst/rankSecond/rankLose/oppFinish/rankStep/handDiffWeight）、blockOppLeftMax（topK 3 负/7 中性说明 5 附近有梯度）从未单独扫过。**tools/ 无专用 sweep 工具，需先建**。判据：≥53% 且 CI 下界>50% 才正向。
2. **GD_MCTS_LEAD_TOPK 默认 0→12**：领出剪枝历史 40 局 K=12 提速 4.3~7×、最优命中 92.5%，但只动热点 1%，此前推迟；若启用需棋力 A/B（7.5% 次优风险）。
- 补位候选按 `estimateHands` 排序、rollout 残局启发式剪枝——收益未证/风险高，暂列观察。

### P2 · 可复现性与场景补测
1. **P1-1 生产应否启用 FIXED_BUDGET**：生产确在 2000ms 墙钟路径，若要保证同 seed 跨负载可复现，可开 `GD_MCTS_FIXED_BUDGET=1`（固定 world×候选评估计数替代墙钟）。代价：棋力中性（47.6%），收益是确定性；启用前按 L1-HANDOFF:210-211 补 v2 独立 A/B。管理钩子 `setBudgetOverrideMs` 保留。
2. **P1-2 PASS_SAME_WORLD**：统计口径自洽，50.0% 中性，生产默认关即可，除非要消除"过/出不同世界"的逻辑瑕疵。
> 两者都属"修可复现/口径"，非棋力；是否启用取决于治理要求，不取决于胜率。

### P3 · v3 纳管与阶段2（需单独立项）
用户总纲：v3 虽为派送代码，须像 v1/v2 一样纳入体系（复用底座、共享模块；独立的是性格，共享的是工具）。只读评估（v3-integrate）结论：

**v3 现状**：接口已统一（同 `engines/index.js` 工厂签名、复用 `identify`/`canBeat`/v2 兜底），registry 已登记、L0_CONTRACT 含 index.js。真正缺失：无专属单测、无 V3 profile/能力声明（风格轴对 RL 主路径实际无效）、未接 decision_base CFG、HTTP 桥接是 v3 私有协议。负向根因澄清：历史数据在 `game.history` 里**齐全**，断裂点是 v3 `gameToPayload`（v3.js:118-136）与 Python `set_view`（py.rs:212/219 强制清零）两处没传——是"v3 私有桥接没复用底座历史口径"，非 L0 缺能力。

**A 类·结构性/默认等价（免 A/B，铁律15）**：A1 sanitizeMove 校验统一走 L0 evaluation/actions 口径；A2 v3 加冻结 profile 常量 + 能力声明（结构对齐 v1/v2，值取现有口径，不改决策）；A3 补 v3 专属单测（payload 往返、非法回退、超时回退 v2、同步接口签名）；A4 HTTP 桥接收敛为"出牌决策"单一积木 + 契约定性文档；A5 env/端口配置（GD_DECIDE_HOST/PORT/URL，默认 127.0.0.1:7101）进 L0 配置清单。

**B 类·改行为（需默认关 flag + ≥400 对 A/B）**：B1（核心）阶段2 喂历史给 RL——改 Rust `set_view` 收 played/history + Python 透传 + v3 payload 补历史序列，根治无端出大牌/压队友；B2 让 styleKnobs 真正影响 RL 出牌；B3 用 L0 评价/枚举做 RL 候选后处理/预筛；B4 改超时回退目标/阈值。让权补丁 37% 已证伪，不做。

**顺序**：先 A3/A1/A2/A5（快速"形似"体系 + 测试护栏）→ A4 定性 → 最后单独立项 B1（唯一能翻盘棋力，工作量大：Rust 重编 + 服务端 + 客户端 + A/B）。**保留同步外观**：不得让平台感知异步（ws.js "界面亮着=托管打出"不变量）。

## 五点五、用户定调（2026-12-16 08:05 CST）

> 用户原话：「按照今天你的建议来，先把工具底盘打扎实，然后我们再来优化三个引擎，尤其是第三个，价值意义很大，很有希望，但要纳入我们这个体系里面来。」

- **阶段顺序**：工具底盘 → 三引擎优化（重点 v3）。
- **v3 定位**：价值意义大、有希望，但必须纳入体系（复用底座、共享模块；性格独立、工具共享）。
- 据此启动：T1 profile sweep 工具（tools/profile_sweep.mjs + PROFILE_SWEEP.md）、T2 v3 纳管 A 类（v3 profile/能力声明、L0 校验复用、env 归口、专属单测）。P0 已完成（reports/mcts-p0-hardening-closeout-1216.md）。

## 六、推荐的下一步（请主控/用户拍板）

1. **先做结构健壮性 P0**（零风险、免 A/B、可立刻提升可维护性）——建议作为一个独立批次交给子代理。
2. **并行准备 P1 的 profile 调参工具与实验登记**（tools/ 下建 profile sweep 脚本 + 登记 flag + 集群透传），为下一轮 400 对 A/B 铺路。
3. **P2 是否启用 FIXED_BUDGET** 需用户决策：生产确在墙钟路径，若重视复盘可复现则启用（先补 v2 A/B）。
4. v3 去留与阶段2 单独立项，不在本批次。

## 七、证据锚点

- 方案A落地/性格上移：mcts.js:27-61、v1/decision.js:20/215、v2/base.js:39/218、reports/mcts-profile-planA-1216.md、reports/mcts-planA-closeout-1216.md、docs/guanlan-08-mcts.md §11。
- 四路 deepEqual 基线：games/guandan/mcts_profile.test.js:29-42/118-142、mcts-profile-planA-1216.md:51-69。
- 三引擎 A/B：docs/guanlan-03-axes.md:23-56、docs/L1-HANDOFF.md §7、reports/v3-ab-final-1215.md、reports/v3-baseline-reconnect-1215.md。
- 旋钮 A/B：reports/mcts-roadmap-abcd-1213.md:48-99、v2-topk-cap-1212.md、v2-topk-up-1213.md、v2-maxsteps-cap-1212.md、v2-worlds-cap-1211.md。
- 算法/确定性：reports/mcts-p1-pair-closeout-1216.md、mcts-pass-world-p1-1216.md、mcts-time-budget-p1-1216.md、value-net-mcts-infeasible-1215.md。
- 架构/测试：docs/guandan-01-charter.md §三、docs/guandan-l0-governance.md:17/66-68、mcts.js:15-20、mcts_profile.test.js、mcts_pass_world.test.js、mcts_time_budget.test.js。
- 生产 drop-in：主控 SSH 实测 `systemctl cat muse-games` + `/proc/<MainPID>/environ`（2026-12-16）。
