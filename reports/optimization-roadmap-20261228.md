# 掼蛋引擎层诊断与实战优化路线图（2026-12-28）

> **后续状态（2026-12-29）**：本表 C1/C4 的原计划默认值与验收口径已被真 ON/OFF 复核与用户决策更新——C1、C4 双 flag 均改 `per-decision` 并补齐对打台真贡还链路；400 对 `v3@v3` 真 ON/OFF 复核 C4 51.5%（412:388）统计中性、C1 49.25%（394:406）中性略负（旧 89.75% 为 `v3@v2` 无 OFF 臂非开关证据）。用户按「还贡策略对整体牌局有助益、效应不明显」决定 **C4 `GD_V3_TRIBUTE_REUSE` 生产默认开并部署（`57dcb9c`，`=0` 显式关）**；C1 生产默认开暂维持待用户决定。权威口径以 `docs/guandan-l0-governance.md` §十与 `reports/{c4-tribute-ab-reeval,c1-l0-post-onoff-reeval}-20261229.md` 为准，下文保留 12-28 原始计划文字。

> 性质：**只读诊断报告**，不改任何生产代码/数据库、不重启服务、不跑集群跑分。
> 取证范围：开发库 `/root/workspace/MUSE/guandan/muse-games`（HEAD `78e94e2`）、`/root/workspace/dsh-cluster`、`/root/workspace/life/muse-games/tools/gpu_similar.mjs`（GPU 封装所在）、`/root/ops/docs/{asus-gpu-plan,dsh-cluster,system-changelog}.md`，以及 HCX `~/guandan-rl/src/{py.rs,features.rs}` 只读核对。
> 权威口径：`docs/L1-HANDOFF.md` §5/§6/§7、`docs/guandan-l0-governance.md` §九/§10.3/§11、`docs/guanlan-03-axes.md` §六、`docs/ai-optimization-1210.md`、`reports/mcts-optimization-roadmap-1216.md`、`reports/engine-ab-v3-vs-v2-20261226.md`、`reports/b-class-closeout-1215.md`、`reports/v3-a4-bridge-fuse-1217.md`、`reports/v3-bomb-finish-pass-plan-1218.md`。
> 已知结论不重复劳动：v3 对 v2 78.62%（可达节点 93.57%）；v1 profile 旋钮线边际收益耗尽；v3 纳管 A 类 5/5 收口；v2 COMPO/ROLE/TEMPO/TOPGUARD 默认关；MCTS 两个 P1 中性未启用；BC 线判死封存、v3 案例库检索路线已证伪。

---

## 一、各引擎能力边界与已知短板（代码级）

### 1.1 v3 潜渊（默认引擎，RL 学习型）

**架构与协议**（`engines/v3.js`、`engines/v3_worker.js`、`tools/gd_decide_server.py`、HCX `gd-decide.service:7101`）：
- `decide(game, seat, tier, styleKnobs)` 保持同步外观；`ensureWorker()` 懒起单个 worker 线程，`syncDecide()` 用 `Atomics.wait(view, 0, 0, 6000)` 同步等 `SharedArrayBuffer`，worker 侧 `httpPost()` 超时 `REQ_TIMEOUT_MS=5000`（`v3_worker.js:14`）。
- 协议 `POST /decide`：`{level,current,hands,last, history,played,lastPlayer,passes,finished}` → `{move:[kind,key,[ct]],guard}`；`card_type = rank*4+suit`（`cardToType`/`typeToCards`，花色序由 L0 `rules.SUITS` 派生）。服务端 `build_game()` 用 `_core.classify_cards` 反推 `kind/key`，客户端零手写映射。
- 三层回退链（`v3.js:332-375`）：进贡/还贡 → `aiTributeCard`；非 `PLAYING` → v2；payload 无效 → v2；熔断打开 → v2；`syncDecide` 返回 null → v2（`v3Fallback:'transport'`）；`sanitizeMove` 拒绝 → v2（`v3Fallback:'sanitize'`）。
- 熔断器 `GD_V3_FUSE`（默认开，`FUSE_THRESHOLD=2`、`FUSE_PROBE_EVERY=10`，纯计数零时钟，只统计传输层失败）；故障注入实测决策 1/2 各 6043/6028ms、决策 3/4 各 9ms（`reports/v3-a4-bridge-fuse-1217.md` §2.4）。

**输入特征边界**（`reports/v3-stage2-history-1216.md` §一、HCX `~/guandan-rl/src/{features.rs,py.rs}` 只读核实）：
- 模型 `dims()=(1576,128,140,446)`；`HIST_LEN=128`，网络 `hist_len=96`（右对齐截断），历史走 LSTM（`FastNet.init_root_lstm`）。
- 状态真源：`encode_state` 的 `unseen()` + 3 对手 `played` 108 位；`dealt` 不参与特征。`features.rs:240` 有 `w.onehot(4, (g.passes as usize).min(3))`；`features.rs:241-246` 消费 `tribute` 特征；`features.rs:18` 注释「a round has about 80 incl. passes」说明 pass 在训练历史中占主体。
- `py.rs:174-196` 的 `set_view` 已支持 `tribute/anti_tribute/a_fail/team_level/banker/pending_returns/lead_after_tribute/last_move/history/played/last_player/passes/finished`。

**代码级短板（本次新发现，均有确定证据）**：

| # | 短板 | 证据位置 | 影响 |
|---|---|---|---|
| V3-1 | **`passes` 恒为 0**：`gameToPayload` 发 `passes: game.passCount || 0`，但全库 `passCount` 只在 `game.js:57` 初始化为 0，无任何写入点（`play()` 的 pass 分支 `game.js:195-208` 只写 `seatPlays/responders/history`，不递增 `passCount`） | `engines/v3.js:250`、`games/guandan/game.js:57,195-208`；`v3.test.js:360` 单测构造 `passCount:3` 是**人造值** | `features.rs:240` 的 `passes` onehot(4) 永远只落 slot 0；阶段2「补 5 参数」中 `passes` 实为空转 |
| V3-2 | **`history` 丢弃全部 pass**：`buildHistory` 过滤 `h.action !== 'play'`，只发 play 条目；`buildPlayed` 同理 | `engines/v3.js:259-283` | 与训练侧 `encode_history`（含 pass、约 80 条/局）口径不一致；Rust `history` 序列变成「只出过牌」的稀疏序列 |
| V3-3 | **服务端 `set_view` 大量字段缺省/写死**：`build_game` 调 `set_view([level,level], 0, level, hands, current, [], False, [0,0], 1, [], 0, lm, ...)`，`team_level`、`banker`、`tribute`、`anti_tribute`、`a_fail`、`pending_returns`、`lead_after_tribute` 全为默认 | `tools/gd_decide_server.py:95-98` vs `py.rs:174-196`；`features.rs:241-246` | 贡还换牌虽已体现在 `hands` 中，但 `tribute` 特征向量恒空；队伍级 level/庄家信息缺失。这是「阶段2 只补了 5 个参数」的剩余半边 |
| V3-4 | **进贡/还贡不接 RL、还贡退化为无策略兜底**：`decide()` 对 `TRIBUTE && tributeTask.from===seat` 调 `aiTributeCard`（进贡最大牌、还贡**最小合规牌**），`decideTribute()` 恒 `null`；v2 同场景走 `decideTributeFor(..., true)` → `chooseTributeAction`（三原则/双模式策略） | `engines/v3.js:333-342,378-380`、`games/guandan/tribute.js:131-161`、`tools/arena_core.mjs:60-66` | 进贡无选择权影响小，但**还贡是 v3 明确弱于 v2 的能力点**，且违反「共享底座」总纲的可复用性 |
| V3-5 | **风格轴与 MCTS profile 对 RL 主路径完全无效**：`V3_CAPABILITIES.styleKnobsConsumed=false`、`mctsProfileConsumed=false`；`styleKnobs` 只在回退 v2 时透传。平台 `DEFAULT_ROOM_STYLE='aggressive'` 在 v3 主路径上是空操作 | `capabilities.js:44-48`、`engines/v3.js:44-46,341,347,353,370,374`、`engines/index.js:60-68` | 线上房间默认 aggressive 与 balanced 在 v3 下逐字节相同；B2 未立项 |
| V3-6 | **`sanitizeMove` 防御缺口**：① `kind===0` 直接返回 pass，不校验是否领出（领出不能过，否则 `play()` 报错 → `arena` 记 err）；② 只做单一 `identify` + `canBeat`，未复用 `game.js:229-235` 的歧义牌型多候选恢复（如 88 99 + 2 百搭），可能误拒合法牌而回退 v2；③ `typeToCards` 按 card_type 顺序恢复牌对象，同点数同花色两副牌的 id 可能与 RL 意图不同（牌面等价，风险低） | `engines/v3.js:288-318`、`games/guandan/game.js:195-199,229-235` | 正常路径命中率低，但属可防御的健壮性缺口 |
| V3-7 | **服务端裸网络 + 单点串行**：`GameAgent(MODEL, device="cpu")` 无 `endgame` 配置；`ENDGAME_FAST` 实测 5.2~7.0s 超 6s 超时被否；`GD_FINISH_GUARD` 硬兜底（一手走完，队友≤2 张跳过）是服务端唯一策略补丁。全局单 worker 串行 + `Atomics.wait` 阻塞主线程 | `tools/gd_decide_server.py:45-47,55-60,102-132`、`reports/v3-bomb-finish-pass-plan-1218.md` §2.4/§3 | 已知 RL 失误（189 例一手可走完却 pass，原打法队伍胜率 29.6%）；服务抖动时延迟放大 |
| V3-8 | **超时/熔断阈值与生产参数未进集群透传**：`dsh.cluster.json` v3ab 的 `envPassthrough`（:422-458）无 `GD_V3_FUSE`/`GD_FINISH_GUARD`；源头 `/root/workspace/dsh-cluster/config/tasks.json` 同样缺失，靠生成器账本 active flags 补齐 | `dsh.cluster.json:422-458`、`dsh-cluster/config/tasks.json` | 集群口径与生产 guard/fuse 参数可能分叉 |

### 1.2 v2 谋定（唯一运行时兜底，知识驱动）

- **决策流**（`engines/v2.js:91-207`）：贡还 L0 策略 → 残局（`hand.length<=8` 且其余≤12，`solveEndgame` 单方精确求解，`score>=2` 短路，`ENDGAME_MAX_HANDS=3`，固定节点预算 `GD_EG_NODE_BUDGET=6000`，`GD_ENDGAME_SUIT_KEY` 默认 0）→ `role`/`mlbel`/`compo`/`tempo`/`topguard` 五层**全默认关** → `coreDecide`：`tier>=4` 走自有启发式 policy + `shared/mcts.js`（`V2_MCTS_PROFILE`，生产 `GD_V2_WORLDS=12`、`GD_MCTS_TIME_BUDGET=2000`）；弱档回落 `v2/base.js:decideWithCfg`。
- **启发式底座**（`v2/base.js:132-209`）：一把走完 → 队友让权（`shouldYieldToPartnerV2`）→ 对手临门必压（`oppMin<=cfg.blockAt||3`）→ 归一化评分（先把与候选无关的 `before=estimateHands(hand,level)` 提到 map 外，再算 `handsSaved/before`、power 占比 0.5、张数占比 0.45/0.2、`TYPE_HARDNESS/5*0.3`、级牌/王惩罚 0.25、A/K 惩罚 0.12、noise）。
- **已知短板**：比 v1 慢约 4.7×，但 `reports/mcts-perf-closeout-1215.md` 实测证伪 `estimateHands` 缓存提速（单次 0.4~1.05ms，34 个 `remain` 互不重复，优化到 0 也只快 0.7%），根因是 MCTS 25 世界×5 候选×80 步 rollout 规模；生产墙钟 `GD_MCTS_TIME_BUDGET=2000` 真实触发 P1-1 确定性漂移（`reports/mcts-optimization-roadmap-1216.md` §二）；`GD_ENDGAME_SUIT_KEY` 默认 0 的花色串键未收口；残局只算单方出清速度无对手拦牌模型；COMPO 负 -8~-9、ROLE 中性、TEMPO/TOPGUARD 50% 中性、EG2 对抗解 38.8% 负向。

### 1.3 v1 磐石（已退出生产 registry，仅离线冻结基线）

- CFG 五档真源在 `engines/shared/decision_base.js:19-30`（`ai.js` 已拆分迁出），`capabilities.js:TIER_CAPABILITIES` 是只读镜像；tier1-3 启发式（decomp/hands*14、牌力减项 avg*1.6+maxP*0.9、炸弹 -100/+230/+110/-120、singleDigest、thrift），tier4/5 走 IS-MCTS + 信念粒子滤波（`BELIEF_MCTS_HAND_MAX=14`，`decision.js:59-120`）与残局短路。
- 已定论短板：`shouldYieldToPartner` 的 `playsBomb` 恒 truthy 缺陷（`GD_FIX_YIELD_BOMB=1` 修复 A/B 46.1% 负向退役，维持「队友领出永远 pass」）；`beliefPressure` 为死代码（tier4/5 在上游 MCTS 已 return）；profile 旋钮线边际收益耗尽（`v1-profile-sweep-1216.md`：blockOppLeftMax 1/2/5 各 400 对全中性）；同样受墙钟预算漂移与残局花色串键影响。

### 1.4 能力对照速览

| 能力 | v1 磐石 | v2 谋定 | v3 潜渊 |
|---|---|---|---|
| 决策机制 | IS-MCTS+信念+启发式 | 知识启发式+MCTS+残局 | RL 网络+服务端 FINISH_GUARD，回退 v2 |
| 历史/记牌 | 粒子滤波信念（tier4/5） | 无（MCTS 世界采样） | `history/played` 已喂，但 `passes` 恒 0、丢 pass、`tribute` 空 |
| 残局 | `solveEndgame`（≤8 张，花色串键默认 0） | 同左 + TEMPO 闸门（默认关） | 仅服务端 `GD_FINISH_GUARD`（一手走完） |
| 贡还 | 进贡最大/还贡兜底 | L0 三原则/双模式策略 | 进贡最大/还贡兜底（**退化为 v1 口径**） |
| 风格轴 | 消费 styleKnobs | 消费 styleKnobs（回退路径） | **仅回退路径消费，RL 主路径无效** |
| 确定性 | 墙钟 2000ms 漂移 | 墙钟 2000ms 漂移 | 决策路径零时钟（熔断纯计数），但依赖远端服务可达性 |

---

## 二、按 ROI 排序的可落地优化候选清单

> 门槛口径：棋力类一律默认关 flag + `tools/engine_ab_template.mjs` ≥400 对 / 800 局 tier5 镜像 A/B，预注册验收见 `reports/engine-ab-template-usage.md` §3（空对照 ~50%、CI 下界 >50%、归属互补、确定性 12/12、games=expectedGames 且 err=0）；结构性零行为变化免 A/B（铁律 15）。所有条目均不得触碰确定性红线（决策路径禁 `Date.now()`）、铁律 12（禁内联牌力字面量）、铁律 14（禁在线对照/扫描）、`data/muse.db` 生产库红线。

### A. 立即可做（零行为变化 / 纯观测 / 门禁补强，免棋力 A/B）

| ID | 目标问题 | 改动位置（文件/函数） | 预期收益 | 验证方式 | 风险/代价 | 红线 |
|---|---|---|---|---|---|---|
| **A1** | 12-26 A/B 中 4 节点 7101 不可达、128 对退化为 v2@v2 却计入分母，事后无法从结果 JSON 归因 | `tools/engine_ab_template.mjs`（输出 JSON 汇总 `v3Fallback` reason 分布 + 可达节点标记）；`tools/arena_core.mjs:85-92` 只读记录 `mv.v3Fallback` | 让任何「伪达标」在当轮即可见，避免 2.35 小时集群白烧 | 本地 2 对空对照 + 故障注入（`GD_DECIDE_PORT=17999`），比对 JSON 字段；逐字节等价证据 | 极低（仅观测字段，不进决策分支；`v3.js:withFallback` 已有 reason 分类） | 零时钟、决策路径不改；免 A/B（铁律 15） |
| **A2** | 集群开跑前不校验 v3 依赖可用性 | `dsh-cluster/bin/cluster.mjs` 节点探活阶段；`dsh.cluster.json` v3ab 增 `requiredEnv`（`GD_DECIDE_HOST`）与 `GD_V3_FUSE`/`GD_FINISH_GUARD` 透传 | 不可达节点直接排除，可达节点独占全部 400 对，样本有效率从 68%→100% | `--probe` + 故意断 7101 的 dry-run，确认队列剔除而非退化 | 低（调度层；需与 `dsh-cluster` 源头同步） | 不碰生产代码/DB |
| **A3** | `sanitizeMove` 领出 pass 不校验、歧义牌型误拒 | `engines/v3.js:sanitizeMove`（:288-318），复用 `game.js:229-235` 的 `canBeat` 候选恢复逻辑 | 消除低概率 `arena err` 与不必要 v2 回退 | `games/guandan/v3.test.js` 补 3 用例（领出 pass / 歧义牌型 / 正常等价），确定性 12/12 | 低；正常路径零命中，默认关 flag 或纯防御分支均可 | 零时钟；免 A/B（附逐字节等价证据） |
| **A4** | 固化 v3 已知边界，防未来「以为 passes 有值」 | `games/guandan/v3.test.js` 增断言：`passes` 恒 0、`buildHistory` 不含 pass、`decideTribute()` 返回 null、`V3_CAPABILITIES` 两项 false | 把 V3-1~V3-5 变成机器可检护栏 | `npm test`（现 278/278） | 极低（纯测试） | 无 |
| **A5** | 集群源码 env 透传缺口 | `/root/workspace/dsh-cluster/config/tasks.json` + 生成物 `dsh.cluster.json` 对齐 `GD_V3_FUSE`/`GD_FINISH_GUARD`；`tools/check_experiments.mjs` 权威清单核对 | 集群与生产口径可对齐 | `check_experiments --strict`、`cluster.mjs --probe` | 极低（配置层，不改行为） | 不改生产默认 |

### B. 需先采集数据（风格 / 分歧标签 / 回放）

| ID | 目标问题 | 改动位置 | 预期收益 | 验证方式 | 风险/代价 | 红线 |
|---|---|---|---|---|---|---|
| **B1** | aggressive 空占位、真人刻意激进样本不足 | `platform/style_capture.js:captureSuggestion` 增 `roomStyle`/`aiStyle` 实值；新建 opt-in「激进房」采集入口；`tools/style_scan.mjs` 离线干净子进程校准 | 按治理 §10.3 用真实样本填 `STYLE_PRESETS.aggressive`，风格轴三档首次闭环 | ≥200 配对样本/旋钮 + 配对 McNemar + 400 对镜像 A/B（详见 §4.2） | 需玩家主动选激进房，采集周期长；风格≠棋力，A/B 可能中性 | 禁止猜值、禁在线扫描、禁 v1/v2 混算、候选值只取 CFG 网格 |
| **B2** | 缺「RL 失误切片」的客观标注 | `tools/gd_decide_server.py:dump`（现成只读 `/dump` 返回 `legal_moves` + `q`）+ 生产库只读 `(room_id,seed)` 关联 | 用真实 Q 分歧定位 B3/B4 的目标场景（如一手可走完却 pass、过度让队友），不靠拍脑袋 | 离线批量 dump + 分歧分布统计；离线命中/一致性门后再进 A/B | 需只读导出授权；Q 值离线口径与实战脱钩是已知风险（`v3-design-1215.md` §四） | 只读生产库；不回灌采集样本进决策路径 |

### C. 需较大工程（改行为，默认关 flag + ≥400 对 A/B）

| ID（ROI 序） | 目标问题 | 改动位置（文件/函数） | 预期收益 | 验证方式 | 风险/代价 | 红线 |
|---|---|---|---|---|---|---|
| **C1 · B3 L0 候选复评**（B 类首选） | v3 已知 RL 失误（189 例一手可走完却 pass、过度让队友、规则差异 2 纯百搭三带二）目前只能事后 `sanitizeMove` 回退 v2 | `engines/v3.js` 在 `sanitizeMove` 后增 `postprocessL0()`（或把服务端 `FINISH_GUARD` 逻辑搬到 L0 共享积木）：用 `enumeratePlays` 检一把走完、用 `solveEndgame` 核残局 3 手、用 `shouldYieldToPartner` 过滤炸队友；新 flag `GD_V3_L0_POST` 默认关 | 不改模型/HCX Rust、不依赖真人样本，直接复用已有 L0 客观底座与 12-18 实证（189 例原胜率 29.6%）；预期显著减少致命漏走 | `engine_ab_template.mjs --engine v3@v2 --tier 5 --games 400 --mirror`，空对照+归属互补+确定性；另跑 189 例回放命中率 | 与 RL 策略口径可能冲突（FINISH_GUARD 护栏误伤 14/189）；需默认关 flag 并登记账本/集群透传 | 零时钟；P-3 引擎积木不进 L0 契约；铁律 15 |
| **C2 · v3 输入特征补全**（阶段2 剩余半边） | V3-1 `passes` 恒 0、V3-2 `history` 丢 pass、V3-3 `tribute/team_level/banker` 缺省 | `engines/v3.js:buildHistory/gameToPayload`（从 `game.history` 的 pass 条目统计连续 pass 数与 pass 序列）、`tools/gd_decide_server.py:build_game`（透传 `tribute` 等已支持的参数）；**HCX `py.rs` 无需重编** | 若方向对，可能复现阶段2 量级收益（空历史→带历史 +47.5pp）；若方向错则负向 | 新 flag `GD_V3_FEATURES=1` 默认关，400 对 tier5 `v3@v2` 镜像 A/B；必须先 `/dump` 对比训练口径 | **高**：改变已验证 93.57% 的输入分布；12-16 报告 §八.1 明确「探针只证有差异未证方向对」 | 零时钟；账本+集群透传；铁律 15 |
| **C3 · B4 超时/熔断阈值** | 7101 抖动时 6s/5s 同步阻塞、熔断恢复慢 | `engines/v3.js:209` `Atomics.wait(...,6000)` / `:159-160` 熔断常量、`v3_worker.js:14` `REQ_TIMEOUT_MS=5000`；新 flag 默认关 | 工程最小；稳态无收益，故障期降低回退延迟（12-17 实测已 12.1s vs 24s） | **非棋力 A/B**：故障注入延迟四态单测 + 生产 `/health` 回退率；若要求棋力则 400 对（预期中性） | 阈值过短会把正常慢决策（ENDGAME_FAST 5.2~7.0s）误判为故障；熔断半开过疏拖慢恢复 | 纯计数零时钟；属诊断/机制型实验（账本 `pairing=none`） |
| **C4 · v3 还贡接入共享策略** | V3-4 还贡退化为最小合规牌，弱于 v2 三原则/双模式 | `engines/v3.js:decideTribute()` 返回 `decideTributeFor(game, seat, true)`（复用 `capabilities/tribute_strategy.js`），`decide()` 的 TRIBUTE 分支同步 | 符合「底座共享」总纲；每局 1~2 次还贡，收益小但口径统一 | 400 对 A/B 或专门 `tools/tribute_ab.mjs` 还贡切片 + 400 对确认 | 低（纯 JS，零网络）；需默认关 flag | 零时钟；铁律 15 |
| **C5 · `GD_ENDGAME_SUIT_KEY` 收口** | 残局 `handKey` 忽略花色导致含万能牌/同花顺时 memo 串键（`reports/endgame-suit-key-c1-1216.md`） | `games/guandan/foundation/endgame.js:49-62` 默认 0→1（P-1 共享层，须事前声明+备份） | 修正 tier4/5 残局错误手数；影响面限 ≤8 张残局 | 400 对 tier4/5 A/B（对 v2 与 v1 各一次）+ 确定性 12/12 | 中（改共享底座，影响 v1/v2） | P-1 门禁；零时钟；铁律 15 |
| **C6 · 生产确定性 `GD_MCTS_FIXED_BUDGET=1`** | 生产 drop-in `GD_MCTS_TIME_BUDGET=2000` 真实触发同 seed 跨负载漂移 | 生产 env drop-in（不改代码） | 恢复复盘可复现性，非棋力收益 | 先按 `L1-HANDOFF.md:210-211` 补 v2 独立 400 对 A/B（历史 47.6% 中性）；`check_determinism.mjs` 12/12 | 中（生产定时预算可能改变耗时分布） | 确定性红线正向项 |
| **C7 · B2 风格进 RL** | 风格轴对 v3 主路径无效（V3-5） | `capabilities.js:V3_CAPABILITIES.styleKnobsConsumed`、`engines/v3.js:gameToPayload`、`gd_decide_server.py`、`guandan-rl` 侧风格参数（可能需要 Rust 重编） | 风格轴三档真正闭环；预期棋力中性（参考 C 风格进 rollout 49.4% 退役） | 依赖 B1 标定完成 + 400 对 A/B + 风格一致性指标（炸弹率/顶牌率偏移） | **最高**：依赖 aggressive 真人样本、Rust 侧无现成风格旋钮、fork 债务（`py.rs.bak-s1` 无 git 分支） | 禁止猜值；改能力声明须同步 A/B |

**不推荐重做（已证伪/判死）**：Q 网络替代 rollout（130ms vs 0.35ms，慢 370 倍）、v3 案例库检索（Top-1 31.6% < 多数类基线 67.4%，真人偏离与胜负零相关）、BC 线 DAgger、COMPO/EG2/让权补丁、`estimateHands` 缓存、ENDGAME_FAST（5.2~7.0s > 6s）、topK/worlds/maxSteps 重扫。

---

## 三、三个重点方向可行性评估

### 3.1 v3 纳管 B 类：B3 性价比最高

| 维度 | **B3 L0 候选复评（推荐先做）** | B4 超时/熔断阈值 | B2 风格进 RL |
|---|---|---|---|
| 所需数据 | **无外部数据依赖**，复用 189 例一手可走完 pass 实证与 L0 枚举/残局求解 | 无（故障注入即可） | aggressive 真人刻意激进样本（现 2762 条 style-capture 全 `style:null`）+ Rust 风格接口 |
| 改动量 | 中：`v3.js` 新增 `postprocessL0()`，不碰 Rust、不碰模型 | 极小：几个常量 + flag | 大：JS + Python + Rust 重编/重训 + 能力声明 |
| 目标问题 | 真实棋力失误（模型主动 pass 让对手头游、规则差异 2） | 仅故障期延迟，不改棋力 | 风格表达，非棋力 |
| 验证 | 400 对 tier5 镜像 + 189 例回放 | 故障注入单测（延迟/回退率），棋力预期中性 | ≥400 对 + 风格一致性指标 |
| 风险 | 规则与 RL 口径冲突、护栏误伤 | 阈值过短误伤慢决策 | 样本不足 + 中性结论风险 + fork 债务 |
| **ROI 结论** | **最高**：有实证目标、零数据依赖、零 Rust 重编、直接复用 L0 共享底座 | 次高（工程最轻但只修可用性） | 最低（依赖链最长，宜排最后） |

补充：在 B3 之前应先做 **C2 的输入特征审计**？不建议并行——两者都改 RL 输入/输出，同轮 A/B 无法归因。建议顺序：**A1/A2（观测与门禁）→ C1(B3) 单独立项 A/B → C2 单独立项 A/B → C4（还贡复用）→ C3(B4) → B1/B2**。若主控更看重「阶段2 完整性」，可把 C2 排在 C1 之前，但须接受「输入语义未证方向」的风险（`v3-stage2-history-1216.md` §八.1）。

### 3.2 aggressive 风格采集与标定：不违反「禁止猜值」

**现状**：`capabilities.js:66-69` 中 `balanced={}`、`aggressive={}`（空占位，禁止猜值）、`conservative={bombFloor:0.8, noise:0.16}`（362+382=744 条真人样本交叉复证，McNemar 16:1 p<0.05；单旋钮 400 对 noise=0.16 为 58.5%[55.1,61.9]）。`data/style-capture-prod-1210.jsonl` 2762 条中 `style` 全为 `null`、`knobs` 全为 `{}`，即**现有历史采集无法直接标定风格**，必须新采。

**采集方案（真人样本不足怎么办）**：
1. **opt-in 激进房**：不改生产默认风格，新增房间级 `style=aggressive` 选项，由玩家主动选择；`platform/style_capture.js:captureSuggestion` 落 `roomStyle`/`aiStyle` 实值（当前 `style` 字段已采集但恒 null，需从房间配置透传）。按 `(room_id, seed)` 关联生产库拿真实结果标签（只读 `matches.result` + `match_players.finish_rank`），并把 v1/v2/v3 分层、禁止混算（`docs/guanlan-03-axes.md` §五、踩坑 10）。
2. **样本门槛**：遵守治理 §10.3「每旋钮 ≥200 配对样本」，建议目标 ≥400 条有效激进房真人配对样本（按 2762 条历史 122 局≈22.6 条/局的密度，约需 18~20 局激进房；考虑激进打法低发生率应预留 30~50 局）。
3. **回放构造标签的合规边界（关键）**：
   - **允许**：用 `tools/style_scan.mjs` 的干净子进程法（每条样本 fork、同口径 tier2 CFG + 空覆盖重算 Δ），把真人回放中**可观测的激进行为**作为标签：炸弹使用/更早用炸、同型压牌选更大点数、对手临门时更积极顶牌、更少让权、领出更大牌；候选值**只取 CFG 五档实测网格**（`bombFloor:[0.10,0.45,0.65,0.80]`、`blockAt:[0,3,4,5]`、`teamplay:[false,true]`、`thrift:[0,0.2]`、`noise:[0.60,0.30,0.16,0.08,0]`），用吻合率单调性 + 配对 McNemar 检验给出候选值，基线必须与候选同档同口径。
   - **禁止**：不得从「高胜率局」反推「应该激进」再填值（那是猜值+事后归因）；不得拿 tier5 建议当 tier2 候选的 Δ 基线；不得在线扫描（铁律 14）；不得把采集样本回灌生产决策路径（§10.3）。
   - 结果标签（名次和 <5 胜 / =5 平 / >5 负）只用于**事后关联检验**，不作为旋钮候选值的来源——`v3-design-1215.md` §九已证「真人偏离 AI 建议与胜负零相关（Pearson 0.007，CI[-0.152,0.167]）」，且唯一显著信号被局质混淆解释。
4. **验收**：填值后走 400 对镜像 A/B（参考 conservative 的 `tools/ab_styleknob.mjs`），并加报风格一致性指标（炸弹率/顶牌率/让权率相对 balanced 的偏移），避免像 C 风格进 rollout（49.4% 中性）一样只看胜率而无从判断风格是否生效。
5. **对 v3 的衔接**：B1 的标定值只服务 v1/v2 的 CFG 风格轴；v3 要生效必须再做 B2（含 Rust 侧风格参数），不可直接把 CFG 旋钮当作 RL 参数猜映射。

### 3.3 华硕 MX150 GPU 服务：能力储备，当前无实质加速

**已落地事实**（`/root/ops/docs/asus-gpu-plan.md` §六、`system-changelog.md` 12-28、`/root/workspace/life/muse-games/tools/gpu_similar.mjs`；**开发库 `muse-games` 尚无此文件**，与任务描述一致）：
- `D:\gpu-venv`（Python 3.13.14 + `torch 2.6.0+cu126`，CUDA 12.6 是保留 Pascal `sm_61` 的最后分支），`D:\gpu\gpu_server.py` 常驻 `127.0.0.1:18992`，接口 `/health` `/bench` `/similar` `/infer`，启动文件夹 + `wscript.exe` 零闪烁自启。MX150 4GB / compute_cap 6.1 / FP32 0.52~0.88 TFLOPS（无 Tensor Core）。
- `gpu_similar.mjs`：`createSimilarBackend()` 优先 GPU、不通回退 CPU；`vectorizeDeal`/`loadReplayCases` 把 `replay-1205.json` 157 局向量化为 33 维检索原型；华硕本机实测 GPU/CPU top5 索引完全一致、分数最大差 0；157 局量级首次 GPU 请求 1932ms（含冷启动），**CPU 更划算**。

| 用途 | 可行性判断 | 依据 |
|---|---|---|
| 相似局面检索 | **当前无业务消费方**；v3 现为 RL 模型而非案例库，案例检索路线已于 12-15 证伪。仅当未来新立「大规模案例/反事实检索」（≥数千局面）且离线命中门通过时，才接入 `createSimilarBackend()` | `reports/v3-design-1215.md` §8.2/§9.3；`asus-gpu-plan.md` §五 |
| 价值网络推理 | **无实质加速**：v3 的 `guandan-medium.pt`（13MB）跑 HCX CPU 仅 ~32~44ms/决策，远低于 6s 超时；迁到华硕多一跳 WSL1 HTTP 桥接且仅 `127.0.0.1` 可见，不能进集群调度 | `reports/v3-stage2-history-1216.md` §五、`dsh-cluster.md` §二十一 |
| 数据集向量化 | 157 局×33 维 CPU 毫秒级，GPU 不划算；GB 级 `selfplay_*.jsonl` 的离线向量化/去重虽有理论空间，但 BC 线已判死封存，无下游消费 | `asus-gpu-plan.md` §二/§六、`system-changelog.md` 12-28 |
| 训练加速 | **不可行**：MX150 4GB + Pascal sm_61 不支持大模型训练；集群 JS 对局/训练全吃 CPU，GPU 不进 `dsh-cluster` 调度 | `asus-gpu-plan.md` §一/§五、`dsh-cluster.md` §二十一 |

**现实限制汇总**：157 局量级 CPU 更划算（GPU 冷启动 1932ms）；4GB 显存 + 无 Tensor Core；WSL1 无 `/dev/dxg`/`/dev/nvidia*`（NVIDIA CUDA on WSL 仅支持 WSL2），必须走 Windows 侧 HTTP + `127.0.0.1` 桥接；服务仅绑 `127.0.0.1`，其他主机不可直连，若要共享需另加反连 HCX 隧道（不碰 12426）。
**结论**：GPU 是「预留能力」而非「提速方案」；本阶段对掼蛋**不投入工程**。

---

## 四、集群跑分结构性缺陷与改进建议

以 2026-12-26 `v3@v2` 400 对 / 800 局 tier5（`reports/engine-ab-v3-vs-v2-20261226.md`、`docs/cluster-usage.jsonl` 末行、8468.9s）为主证：

| # | 缺陷 | 实证 | 改进建议 |
|---|---|---|---|
| **D1** | **依赖资格未前置校验，退化样本混入分母** | 4 节点（本机proot 64 对 / P50Pro 48 / Pixel6Pro 8 / HCX 0）不能直连 HCX:7101，v3 超时/熔断回退 v2，产出 128 对 `v2@v2`=50% 计入分母，把 78.62% 拉低；可达三节点 WSL/TC/Win 合计 509/544=**93.57%** | 开跑前 node probe 阶段每节点 `POST /health` + 2 局 v3 冒烟，不可达节点**剔除出队列**而非静默退化；`engine_ab_template.mjs` 输出 `v3Fallback` reason 计数与按 reason 分层胜率；设 `--min-eligible-nodes` 门禁 |
| **D2** | **节点失败不补局，且「行为退化」不算失败** | `dsh-cluster/bin/cluster.mjs:540-577` `runShards` 有 RETRIES 换健康节点重试并记 `shard.giveup`，但 D1 的退化分片仍返回 `games` 达标、exit 0；掉线后 HCX 0 对由其它节点消化，负载不均 | 把「名义样本」与「有效样本」分开，有效样本按 `v3Fallback` 过滤；`--resume <taskId>` 补缺 SOP 化并强制；`attributionCheck.ok` 与 `fallbackRate` 纳入退出码门禁（当前 12-26 用 `--no-selfcheck`，仅事后核验 `sum=1`） |
| **D3** | **env 透传与生产口径分叉** | `dsh.cluster.json` v3ab `envPassthrough` 无 `GD_V3_FUSE`/`GD_FINISH_GUARD`；源头 `dsh-cluster/config/tasks.json` 同样缺；`GD_DECIDE_HOST` 必须手动显式带，漏带即全打 `127.0.0.1` 退化 | v3ab 声明 `requiredEnv` 与 `prodEnvSnapshot`（开跑比对生产 `/health` 的 `guard`/`model_sha256`），缺失即拒跑 |
| **D4** | **代码 hash 漂移导致伪结果** | 12-26 前两轮 400「局」实跑旧目录 `v3_vs_v1_arena.mjs`（1 单位=1 局），41.0%/42.38% 作废；根因本地集群根缺同步 `engine_ab_template.mjs` 与 `dsh.cluster.json` argTemplate（`reports/engine-ab-template-usage.md` §2） | 开跑前机器校验两端 `bundleHash` 与 `task.start` 一致，并抽查节点命令行含 `engine_ab_template.mjs --engine-a v3 --engine-b v2`；做成 `--strict-hash` 门禁 |
| **D5** | **分片超时与长窗口故障暴露** | 默认 `--shard-timeout 600000` 在 tier5 高负载下不足，须显式 `1800000`；全轮 8468.9s（~2.35h） | 任务级 `shardTimeout` 声明进 `dsh.cluster.json`；加中途心跳与「连续 N 分片出现 fallback/err 立即中止」熔断，避免白烧 2 小时 |
| **D6** | **账本与报告口径不一致** | `docs/cluster-usage.jsonl` 12-26 条目记可达节点合计 90.8%，而 `reports/engine-ab-v3-vs-v2-20261226.md` 逐节点表合计 509/544=93.57% | 统一以逐节点表 93.57% 为准，修正账本摘要；记账脚本从结果 JSON 自动算而非手填 |

---

## 五、共享红线与门禁检查表

- **确定性红线**（`docs/L1-HANDOFF.md` §5）：决策路径禁 `Date.now()` / `performance.now()`；计时仅可用于不影响决策的统计输出。`v3.js` 熔断器、回退分类已零时钟；任何新 flag 必须照此实现并过 `tools/check_determinism.mjs` 12/12。
- **铁律 12**：禁内联牌力字面量，一律经 `evaluation.js` 的 `power/powerOf/cardValue`。
- **铁律 14**：对照/扫描/重算不得插入线上决策路径（须进程外独立 fork，见 `platform/style_capture.js` 与 `tools/style_scan.mjs`）。
- **铁律 15**：默认逐字节等价；结构性修复免 A/B 须附 deepEqual/快照证据；P-1 文件（`ai_mcts.js`/`ai.js`/`belief.js`/`endgame.js`）事前声明+备份。
- **实验治理**（`docs/guandan-l0-governance.md` §11）：新 flag 默认关、登记 `dsh.experiments.json` + `tools/check_experiments.mjs` + `dsh.cluster.json` 透传，棋力类 ≥400 对镜像 A/B + 空对照 + 归属互补 + 确定性；中性/负向限时退役。
- **生产库红线**：`data/muse.db` 绝不修改、绝不入库；回放关联只读 `DatabaseSync(..., {readOnly:true})`，键为 `(room_id, seed)`。
- **已删文件禁复活**：`engines/v3net.js`、`tools/arena.mjs`、`tools/tier_arena.mjs`、`tools/legacy/ai_legacy.js`。

---

## 六、证据索引

- 引擎：`games/guandan/engines/v3.js`（`gameToPayload`/`buildHistory`/`buildPlayed`/`sanitizeMove`/`syncDecide`/`fuse`）、`v3_worker.js`、`index.js`、`v2.js`、`v2/base.js`、`shared/decision_base.js`、`shared/mcts.js`、`games/guandan/capabilities.js`、`games/guandan/foundation/endgame.js`、`games/guandan/game.js`、`games/guandan/tribute.js`、`tools/gd_decide_server.py`、`tools/engine_ab_template.mjs`、`tools/arena_core.mjs`、`tools/style_scan.mjs`、`platform/style_capture.js`。
- 远端只读核实：HCX `~/guandan-rl/src/py.rs:174-250,465-466`、`~/guandan-rl/src/features.rs:18-21,183,240-246,281-288`。
- 报告：`docs/L1-HANDOFF.md` §5/§7、`docs/guanlan-03-axes.md` §3/§5/§6、`docs/guandan-l0-governance.md` §9/§10.3/§11、`docs/cluster-usage.jsonl`、`reports/mcts-optimization-roadmap-1216.md`、`reports/engine-ab-v3-vs-v2-20261226.md`、`reports/engine-ab-template-usage.md`、`reports/v3-a4-bridge-fuse-1217.md`、`reports/v3-stage2-history-1216.md`、`reports/v3-bomb-finish-pass-plan-1218.md`、`reports/v3-design-1215.md`、`reports/v1-profile-sweep-1216.md`、`reports/mcts-perf-closeout-1215.md`、`reports/endgame-suit-key-c1-1216.md`、`reports/b-class-closeout-1215.md`。
- 运维：`/root/ops/docs/asus-gpu-plan.md` §六、`/root/ops/docs/dsh-cluster.md` §二十一、`/root/ops/docs/system-changelog.md` 12-28 / 12-26 / 12-18 条目、`/root/workspace/dsh-cluster/bin/cluster.mjs:193-290,540-577,680-760`、`/root/workspace/life/muse-games/tools/gpu_similar.mjs`。
