# GD_V2_MAXSTEPS rollout 步数上限 80→40 A/B（B-3，待跑）

## 背景
- A 阶段把 MCTS 抽成纯搜索积木（commit `b1c3ca1`，零行为变化）；B 阶段逐个调旋钮找棋力。
- B-1（worlds 25→12）**inconclusive**，B-2（topK 5→3）**显著负向**（46.3%，p=0.0418）→ 默认保持。
  B 阶段至此只剩一个从未接线的算力旋钮：`maxSteps`。
- 全仓核验（2026-12-12，B-2 提交 `78e4c4c` 时点）：`80` 这个步数上限出现在三处
  `engines/shared/mcts.js:446`（`rollout` 形参默认）、`:485` 与 `:651`
  （`mctsRank` / `evalPass` 的 `opts.maxSteps ?? 80` 兜底）；当时 v1（`engines/v1/decision.js:177-186`）与
  v2（`engines/v2/base.js:179-189`）的 `opts` **都没有传 `maxSteps`**
  → 两个引擎永远吃默认 80，**从未做过 A/B**。
  （B-3 已在 `v2/base.js` 新增注入，见下「方案」。）
  `GD_MCTS_MAXSTEPS` / `GD_MCTS_STEPS` 这类 env 名此前在任何源码里都不存在。
- `maxSteps` 与 `topK`/`worlds` 是**不同维度**的算力旋钮：
  - `worlds` = 采样多少个世界（横向宽度，B-1 测过）
  - `topK` = 每个世界验几个候选（横向宽度，B-2 测过）
  - `maxSteps` = 单个 rollout 往前跑多少步（**纵向深度**，没测过）
  一局实际打完在 80 步以内就自然结束（`while (g.phase === PLAYING && steps < maxSteps)`），
  所以砍到 40 只影响「80 步内还没打完」的长局 rollout —— 那部分本来就只是「跑满步数后按 payoff 分」
  的粗糙估值，砍半有望省算力而**不损失精度**，这是与 B-2 的关键区别：
  B-2 砍的是候选面（丢了就永远搜不到），B-3 砍的是估值截断长度（截断后仍是估值）。

## 方案（收益 / 代价）
- 新增 v2 专属 env `GD_V2_MAXSTEPS`（默认未设 → **不写 `opts.maxSteps`**，走共享默认 80，逐字节等价）。
  改动点仅 `engines/v2/base.js` 的 `decideWithMCTS`，紧跟 `GD_V2_TOPK` 之后：
  ```
  const stepsOverride = Number(process.env.GD_V2_MAXSTEPS);
  if (Number.isInteger(stepsOverride) && stepsOverride > 0) opts.maxSteps = stepsOverride;
  ```
  与 `GD_V2_WORLDS` / `GD_V2_TOPK` 同款：只在 v2 传递处注入，不动共享 CFG、不影响 v1。
- **口径一致性已核**：`decideMCTS` 在 lead 分支（`mcts.js:630`）把 `opts` 传给 `mctsRank`
  （其内部 rollout 在 `:511` 读步数），在跟牌分支（`:638`）把**同一个 `opts`** 传给 `evalPass`
  （`:648`）。即：一次决策只走其中一条，但两条路径共用同一 `opts.maxSteps`，
  不会出现「实打分」与「过牌评估」步数不一致的隐性偏差。
- 收益：若 40 步棋力不降，v2 长局 rollout 少跑一半步数（省算力、降单步延迟）。
- 代价：超过 40 步的长局估值截断更早，可能误判「慢热牌型」的收益。
- 一次一个旋钮：本次只测 maxSteps；topK 与 worlds 已分别测过，不混入。

## 验证（默认零变化）
- 新增 `tools/mcts_default_fingerprint.mjs`：v2 引擎跑 6 局固定 seed（覆盖 tier 1/3/4/5），
  输出 `history` 的 sha256。这是本轮补的**跨提交**比对手段（确定性门禁只证明「同码两跑一致」，
  不能证明「改码前后一致」）。
- 实测（同一脚本、同一 seed、同一进程口径）：
  - B-2 提交 `78e4c4c`（`GD_V2_MAXSTEPS` 出现 0 次）→ `FP_SHA f1b501c4942827ee8f2fb8285cdce55febe3b4dfc0dd7fab5587c5c8debd8005`
  - B-3 当前树（含新注入，env 未设）→ `FP_SHA f1b501c4942827ee8f2fb8285cdce55febe3b4dfc0dd7fab5587c5c8debd8005`
  - **两次完全相同**（6 局固定 seed 样本内未观察到任何差异）。
    这是默认路径零漂移的采样证据；严格说不能穷尽所有局面，但结合「未设 env 时代码根本不写
    `opts.maxSteps`」这一事实，可确认默认路径走的就是原共享默认值 80。
- 确定性门禁 `tools/check_determinism.mjs`：12/12 组两次结果逐字节一致。
- `npm test`：契约 14/14、L0 16/16、账本门禁全绿（89 用例通过）。

## A/B 设计
- 账本条目 `v2-maxsteps-cap`：flag=`GD_V2_MAXSTEPS`，on=`40`，off=`0`（默认 80），
  engine=v2，tier4，mirror-seed，minPairs=80，probe=true，control=false。
- 门禁：重生成 `dsh.cluster.json` → 本地小样本归属自检（`--count` 小样本，看 `SELFCHECK ✅`）→
  集群 `--task experiment --spec v2-maxsteps-cap --engine v2 --games N --tier 4 --no-selfcheck`。
- `--shard-timeout` 用 7200000（2h）；B-1 已证明 30min 会误杀本地 ssh 客户端。
- 目标 400 对（800 局）。B-2 实测 784 局约 2.5h，B-3 若 rollout 真变短，理论更快。

## 风险
- **假阴性风险（本轮特有）**：若 `maxSteps=40` 让 rollout 更快，总耗时下降；但若几乎没局超过 40 步，
  那这个旋钮的 A/B 就**接近空转**（两臂行为几乎相同）→ 预期胜率贴近 50%、CI 通吃。
  这是「无害但也无用」的结论，与 B-2 的「有害」不同。跑前先测**长局占比**作为诊断（见下）。
- 估值截断可能伤慢热牌型 → 看分层（残局/特定牌型）。
- 新增 env 注入点扩宽接口面，但默认逐字节等价且有指纹门禁。
- 集群稳定性：B-2 验证了 revive 补丁 `d423894` 有效（本轮 10 掉线 8 恢复）。

## 跑前诊断（决定这个实验是否值得跑完整 400 对）
量了 144 次 rollout 的步数分布（临时脚本用基座 `sampleWorld/forkWorld/greedyMove`
按 `rollout` 逐行同口径复刻，只为统计步数；临时脚本跑完已删，逐样本未留存，
以下为当时一次性计算的聚合结果，口径写明以便复核）：
- 中位数 24 步，p25=1，p75=65，max=80，均值 32.57
- =80 步 11.1%（16/144）；≥60 步 27.8%（40/144）；≥40 步 44.4%（64/144）
  （三个集合嵌套：=80 ⊂ ≥60 ⊂ ≥40）
- 真正会被 40 步上限**截断**的是 >40 步（=40 不受影响）约 32%；其中 60 步以上约占 28%。
- 省步数口径：按 `Σmin(实际步数, 上限)` 加权，(Σmin(s,80) − Σmin(s,40)) / Σmin(s,80) = **34.5%**。
  这是步数加权值，不等于「被截断局数占比」，两者不可混用。

结论：分布双峰，一半 rollout 20 步内结束，但约 44% 触及/超过 40 步上限（其中 28% 达 60 步以上）→
**不是死旋钮**，值得跑完整 400 对。与 B-2 的区别：B-2 砍的是候选面（丢了搜不到），
B-3 砍的是长局估值尾部（本就是按 payoff 粗估），预期更可能中性，但**不作结论**。

## 归属自检（2026-12-12 21:03 完成）
`node tools/experiment_worker.mjs --start 0 --count 3 --spec v2-maxsteps-cap --engine v2 --tier 4 --selfcheck`：
- 互补和 **100.0%**（ON恒偶 66.7% : ON恒奇 33.3%，目标≈100%，tol=0.08）
- 探针：ON恒偶→偶座写ON ✅（152 条）；ON恒奇→奇座写ON ✅（143 条）
- `SELFCHECK ✅ 通过`

子代理只读核实（文件行号）：`minPairs=80` 只是声明、不参与门禁判定；`--count` 即 N，
自检共跑 **2N 局**（不是 4N）；tier 必须=4（<4 时 v2 走 ownBaseDecide，不读此 knob，
会"绿但空转"）；互补性因同 seed 确定性而结构性恒为 1，属翻转/确定性检查而非统计功效检查。
早先 `--count 12`（24 局）在 proot 上 40 分钟超时未完，改 `--count 3`（6 局）约 16 分钟完成。

## 判定标准（跑前锁定）
- 胜率 ≥ 53% 且 95% CI 下界 > 50% → 正向，可作为 v2 新默认（80→40，省算力）。
- 胜率 ≤ 47% 且 95% CI 上界 < 50% → 负向，保持 80，结论落纸归档。
- 其余（区间跨 50%）→ inconclusive，不改默认；若同时被时长指标证明"几乎不触发"，记为死旋钮。

## A/B 结果（2026-12-13 00:06 CST，已跑完）

集群：`cluster.mjs --task experiment --spec v2-maxsteps-cap --engine v2 --games 400 --tier 4 --no-selfcheck --shard-timeout 7200000`
→ 目标 400 对 = 800 局，**实得 784 局**（缺 16 局 = 2.0%，与 B-2 同款尾段节点掉线缺额），
**err=0**，6 节点参与（Pixel6Pro 开局 LAN 连接异常被跳过），耗时 10957.6s（约 3.0h）。

- 结果：ON(maxSteps=40) **445** : OFF(maxSteps=80) **339** → 开启方胜率 **56.8%**。
- 统计：95% CI **[53.27%, 60.19%]**，双侧 p = **0.0002**（vs 50%）。

### 判定：正向（按跑前锁定标准执行）
- 跑前标准：胜率 ≥53% 且 95% CI 下界 >50% → 正向。
- 实测：56.8% ≥ 53% ✅，CI 下界 53.27% > 50% ✅ → **判定正向**。
- 结论要点：缩短长局 rollout 步数（80→40）**反而变强约 6.8 个点**，且统计显著。
  与 B-2（topK 5→3 变弱 3.7 点）形成干净对比，机理自洽：
  - B-2 砍的是**候选面**：第 4/5 名候选一旦砍掉就永远搜不到 → 变弱。
  - B-3 砍的是**估值尾部**：rollout 跑满 80 步的长局本就只按 payoff 粗估，
    提前截断反而减少了长链 rollout 的噪声累积 → 变强。
- 同时省约 34.5% 的 rollout 步数（跑前诊断的加权口径），**棋力与算力双向受益**。

### 关于是否改默认（另行确认，不在本实验结论内）
- 本实验只证明「40 更强」，但默认路径当前仍是 80（逐字节等价未动）。
  改默认属于**一次一个变更**，需单独确认后再做，并同步跑门禁与确定性指纹。
- 若确认切换：把共享默认值 80→40，或只把 v2 的调用默认改为 40；
  两者对 v1 的影响面不同，必须在确认时一并定夺。

## 过程说明

- 本轮全程只按跑前锁定标准在终点判定一次；中途未据累计胜率下结论（B-2 教训）。
- 节点自愈：P50Pro 多次掉线并重排队（含 `gi=-` 空转重连的收尾噪声），
  B-1 修复的 revive 补丁持续生效。Pixel6Pro 开局缺席未参与。
- 集群工具在本轮运行中升级了热加入能力（`q.join()` / `startPoolKeeper`，commit `cfc8aab` / `2a4caeb`），
  但本进程启动于升级前约 2h，仍是旧代码、无热加入能力；经只读核实（子代理）确认
  PID 26081 无法中途纳入 Pixel6Pro，且实验无断点续跑，故选择不重启、跑完当前轮。
  下一轮开跑时 Pixel6Pro 可正常入池或运行中热加入。
