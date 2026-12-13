# GD_V2_WORLDS 世界数 25→12 A/B

> 2026-12-12 追加 B-1 大样本设计与判定标准；下方「A/B 结果」的小样本为历史记录。

## 背景
生产 v2 强档（tier4/5）出牌慢。根因：无 value model（历史已证伪接入）+ MCTS 时间预算默认关闭，每次决策跑满 25 世界 × ≤5 候选 × 80 步，真实起手单手平均 799ms、最慢 1297ms（空载实测），偶发更长。

## 方案
v2 专属 env 开关 `GD_V2_WORLDS`（默认 0 = 沿用 CFG 的 25，逐字节等价）：
- 改动点仅 `engines/v2/base.js:177` 的 `worlds`；
- v1/v2 共用 `decision_base.js` CFG 单例，故**只在 v2 传递处覆盖**，不动共享 CFG、不影响 v1。

## 验证（已确认）
- 默认零变化；设 12 后 v2 平均 759ms→378ms（约 2×），v1 基本不变（276ms→238ms 噪声）。
- determinism 门禁 12/12 绿。

## 风险
世界数减少 → 采样方差增大，可能掉棋力。历史"15 世界 55%"证据出自带 value model 的旧配置（guandan-ai-v2.md:25,57），当前无模型不可直接套用。必须 A/B。

## A/B 结果
- 本机 runMirrored 12 对镜像 = 24 局，tier4 v2，err=0，耗时 1457s：
  - on(12 世界) 11 : off(25 世界) 13 → 胜率 **45.8%**。
  - 95% CI 约 [26%, 66%]，完全覆盖 50% → **样本太小，统计上无法定论**。
  - 但已排除 value model 那种灾难性崩盘（25%）；点估计略低于 50%，在噪声内。
- 判定标准（胜率≥47% 上线）：单看 45.8% 略低于线，但 n=24 无统计效力，不能直接判定。
- 待决：跑集群大样本（400 对，世界数减半后速度约 2×）确认，或灰度上线观察。

## B-1 集群首跑（2026-12-12，中途中止）

- 自检（本地 4 对，双方向）：`SELFCHECK ✅`——互补和 100%，ON/OFF 探针随座位翻转（205/204 条），确认 `GD_V2_WORLDS` 在 v2 真实生效。
- 集群 `--task experiment --spec v2-worlds-cap --games 400 --tier 4 --no-selfcheck --shard-timeout 1800000`：
  开局 6 个远端节点瞬时 SSH 失败（退出码 255），experiment runner **无 revive 机制**（不像 bench/gen 有 `q.revive()`），
  剩余分片全部落到最慢的本机 proot，预计 >20h，故中止。
- **首跑中止时有 144 局（9 分片，err=0）**：ON(12) 68 : OFF(25) 76 → **47.2%**，
  95% CI [39.3%, 55.3%]，双侧 p=0.56 → **统计上无法定论**。

### 工具缺陷两则（均已修/定位）
1. `dsh-cluster` 的 `runExperiment` 缺少节点掉线自愈 → 子代理按 bench/gen 同款补 `q.revive()` revive 循环，
   提交 `d423894`（仅 `bin/cluster.mjs`，+28/−1，`node --check` 通过）。实测 revive 生效（12 死 11 活）。
2. 真正的批量掉线根因：`sh()` 的 `execFile(timeout=SHARD_TIMEOUT)` 超时会杀**本地 ssh 客户端**，
   远端分片 >30min 时在 30min 处被批量切断（07:35/07:44 两波各 6 节点）。
   第三次把 `--shard-timeout` 放到 7200000（2h）后不再有 30min 批量断，但环境整体过载
   （多节点 load 2–3×、SSH 间歇失败、14min 仅完成 16 局），无法在合理时间跑完。

### B-1 结论（2026-12-12）
- 三批证据一致指向「12 世界略弱于 25 世界」但**均不显著**：
  | 批次 | ON:OFF | 胜率 | n | 95% CI | p |
  |---|---|---|---|---|---|
  | 本机小样本(12-11) | 11:13 | 45.8% | 24 | [26,66] | — |
  | 集群首跑(中止) | 68:76 | 47.2% | 144 | [39.3,55.3] | 0.56 |
  | 集群二跑(中止) | 91:101 | 47.4% | 192 | [40.5,54.4] | 0.52 |
  | 集群三跑(中止) | 5:11 | 31.3% | 16 | 样本太小，忽略 | — |
- **判定：inconclusive（无法定论），不改默认值，不把 25→12 当正向优化推广。**
  生产 `GD_V2_WORLDS=12` drop-in 是止血提速用的，棋力收益未被证实；是否保留由速度收益/风险偏好单独决策，不挂在 B-1 结论下。
- 账本 `v2-worlds-cap.conclusion` 更新为上述结论；保留 `active`/`active-research`（未 retire，因证据不足以下正向或负向定论）。

## B-1 大样本设计（2026-12-12，用户已确认；首跑因工具缺陷中止，待修复后重跑）

### 背景 / 问题
- A 阶段已完成能力层解耦（commit `b1c3ca1`），共享 MCTS 现为纯搜索积木；B 阶段要调旋钮找棋力。
- 四个候选旋钮中，经全仓核对只有 `GD_V2_WORLDS` 真正接线且未在集群规模测过：
  `GD_MCTS_TOPK`/`GD_MCTS_MAXSTEPS` **不存在**（`mcts.js:614/485` 只有 `opts.topK ?? 5`/`opts.maxSteps ?? 80`，引擎未传）；
  `GD_MCTS_TIME_BUDGET` 是墙钟诊断开关（机器负载会污染可复现性），不做棋力结论。
- 历史日志 `/tmp/cluster_steps2.log` 的 `GD_MCTS_STEPS=30 → 53.3%` **无效**：该 flag 从未进入源码/账本（git `-S` 零命中），两臂实际同配置。
- 集群配置生成物 `dsh.cluster.json` 停留在 2026-12-11 04:45（早于本实验登记与 A 阶段），
  `tasks.{ab,experiment}.envPassthrough` 与 `experiments.active` 均**不含** `GD_V2_WORLDS` →
  远端 worker 读不到该 env、引擎归属预检/自检 spec 也无声明。**必须先重生成**（纯派生，改前先 diff 审阅）。

### 方案（收益 / 代价）
1. `node scripts/generate_cluster_config.mjs` 重生成 `dsh.cluster.json` + diff 报告
   （dry-run 已确认：`experiments.active['v2-worlds-cap']` 存在，engine=v2/tier4/mirror-seed/minPairs=80/probe=true，
   `ab`/`experiment` 两个任务的 envPassthrough 均含 `GD_V2_WORLDS`）。注意会刷新 `generatedAt`，属受控生成物。
2. 确认 `/tmp/dsh-cluster.lock` 空闲（当前空闲）。
3. **先单独跑归属自检**（experiment_worker 的自检是进程内串行，声明 80 对需 ~2.5h，会撞 900s 超时；
   沿用 TEMPO/TOPGUARD 的既定做法：小样本单独验，再让集群 `--no-selfcheck`）：
   ```
   timeout 900 node tools/experiment_worker.mjs \
     --start 0 --count 8 --spec v2-worlds-cap --tier 4 --engine v2 \
     --flag GD_V2_WORLDS --on 12 --selfcheck
   ```
   确认 `SELFCHECK ✅`（ON/OFF 探针随座位翻转、互补和≈100%）；未过先修工具，不烧算力。
   声明 `control=false` → 不跑空对照（本实验确为非 50% 契约，工具会拒绝 `--control`）。
4. 集群命令（v2 专属路径，按账本声明走 experiment 任务）：
   ```
   DSH_CLUSTER_LAN=0 node /root/workspace/dsh-cluster/bin/cluster.mjs \
     --root /root/workspace/MUSE/guandan/muse-games \
     --task experiment --spec v2-worlds-cap --engine v2 \
     --games 400 --tier 4 --no-selfcheck --shard-timeout 1800000
   ```
   - 400 对镜像（800 局），`on=12` 队 vs `off=0`（CFG 默认 25）队，同档 tier4、同引擎 v2。
   - 引擎归属由 `assertEngineMatchesDeclaration` 入口预检兜底（v2-worlds-cap 声明 engine=v2），
     即使跳过 selfcheck，死 flag / 引擎错配仍会在入口被拒。
   - `--shard-timeout 1800000`：12 世界约 2× 提速，但 OFF 臂仍 25 世界；默认 600000 偏短。
5. 收集 N1 末行 `{games, lowWin, highWin, errs}`；计算胜率 `highWin/games`、二项 95% CI、p 值（vs 50%）。
6. 结果写入本报告 + 更新账本 `v2-worlds-cap.conclusion`（仅当跑完）；保留 active 状态待判定。

### 风险
- **配置漂移**：重生成会刷新 `generatedAt` 与 diff 报告；不改变业务源码/账本，但改动受控生成物 → 跑前 diff 审阅、跑后确认 gate 绿。
- **速度**：全集群 400 对 × 双档世界数，OFF 臂仍 25 世界；上次 24 用本机 1457s，集群并行 7 节点按权重分摊（参考历史 400 对同档约 400–800s，慢节点可能拖至更长）。`--shard-timeout 1800000` 兜底。
- **统计效力**：n=400 对时 95% CI 半宽约 ±5%；若胜率落在 47%–53% 仍无法定论，只能标记 inconclusive，不能当正向推广。
- **可复现性**：本实验走无时间预算路径（默认 `GD_MCTS_TIME_BUDGET` 未设 → Infinity），同 seed 逐字节可复现；线上已设 2000ms drop-in 不影响离线。

### 判定标准（跑前锁定）
- 胜率 ≥ 53% 且 95% CI 下界 > 50% → 正向，建议作为 v2 新默认（世界数 25→12，约 2× 提速）。
- 胜率 ≤ 47% 且 95% CI 上界 < 50% → 负向，保持 25，结论落纸归档。
- 其余（含区间跨 50%）→ inconclusive，不改默认；视收益/代价再决定是否补样本或放弃。

### 回滚
- 无需代码回滚：所有实验通过 env 开关与生成物控制；恢复配置 `git checkout -- dsh.cluster.json` + 重生成即可。
- 任何阶段 `npm test` / gate 失败 → 立即停，不继续烧算力。

---

## 终局 A/B（2026-12-13，400 对跑满，统计有效）

### 执行
```
DSH_CLUSTER_LAN=0 node /root/workspace/dsh-cluster/bin/cluster.mjs \
  --root /root/workspace/MUSE/guandan/muse-games \
  --task experiment --spec v2-worlds-cap --engine v2 \
  --games 400 --tier 4 --no-selfcheck --shard-timeout 7200000
```
- 集群 7 节点全部参与（WSL 经隧道、Pixel6Pro 走跳板），`revive`/负载让路生效（多次 `node.dead → node.revive`、`node.overloaded` 自暂停后恢复）。
- 实际耗时 **6534.6s（约 109 分钟）**，**800 局全部完成、err=0**，无一局失败。

### 结果
| 项 | 值 |
|---|---|
| ON（12 世界） | **374** |
| OFF（25 世界） | **426** |
| 胜率 | **46.8%** |
| 95% CI（Wilson） | [43.3%, 50.2%] |
| 双侧二项 p（vs 50%） | **0.071** |
| err | 0 |

### 判定（按跑前锁定的判据）
- 正向门槛：胜率 ≥53% 且 CI 下界 >50% → **未达**。
- 负向门槛：胜率 ≤47% 且 CI 上界 <50% → 点估计 46.8% 达标，但 **CI 上界 50.2% 越过 50% → 未达**。
- 故判定 **inconclusive**：12 世界既不显著更好、也不显著更差，但四批证据方向一致偏弱。

### 结论与决策
- **不改 v2 默认世界数（保持 25）**。
- 生产 `GD_V2_WORLDS=12` 继续保留为**止血提速值**：速度约 2×，棋力劣化未被统计证实。
- 若后续要继续压这 3.2% 的劣势区间：需 ~1600 对以上才能把 CI 半宽压到 ±2.5%，成本不划算，暂不追加。

### 四批证据汇总（方向一致、均不显著）
| 批次 | ON:OFF | 胜率 | n（局） | 95% CI | p |
|---|---|---|---|---|---|
| 本机 12-11 | 11:13 | 45.8% | 24 | [26,66] | — |
| 集群 12-12 一跑（中止） | 68:76 | 47.2% | 144 | [39.3,55.3] | 0.56 |
| 集群 12-12 二跑（中止） | 91:101 | 47.4% | 192 | [40.5,54.4] | 0.52 |
| **集群 12-13 跑满** | **374:426** | **46.8%** | **800** | **[43.3,50.2]** | **0.071** |
