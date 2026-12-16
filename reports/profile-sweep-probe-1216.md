# profile sweep 探路 A/B 数据报告（2026-12-16）

> 任务：验证 v1/v2 profile 工具底盘（profile_sweep + env 注入钩子 + 集群透传）能跑出信号，而非空对照恒 50%。
> 本报告为**只读跑数 + 数据记录**，未改任何源码 / 账本 / 文档正文，未 git commit。
> 跑数主体：`ab_collide.mjs`（与集群 `--task ab` 同一内核 `ab_core.runMirrored`，本地 4 进程，无集群算力开销）；集群 probe 与门禁用 `/root/workspace/dsh-cluster/bin/cluster.mjs`。
>
> **追加结论（09:30）**：按主控反馈补做「敏感键 + 传输真实性」验证，再定位到两个决定性缺陷（见 §4b / §4c），并跑了 1 组真实集群数据（§3b）。结论已相应修订：**钩子可用，但本轮所有 50% 都是结构性/传输性空对照，集群路径目前不能出真数**。

---

## 0. 结论先行

**底盘部分可用，但有 2 个明确缺陷，探路配置（tier3 × rankFirst）不可能跑出信号。**

1. **env 注入钩子本身完全生效**：`GD_MCTS_PROFILE_V1/V2='{"payoff":{"rankFirst":7}}'` 独立确认 payoff 从默认 100 变 7（两个引擎均是）；按座位探针显示偶/奇座确实读到不同 profile（rankFirst 7 vs 100）。**不是死 flag**。
2. **但 tier3 根本不消费 profile**：v1/v2 的 `resolveV*Profile()` 只在 `cfg.mcts` 分支内被调用；`decision_base.js` 的 CFG 只有 tier4/5 置 `mcts:true`，tier3 走启发式路径、从不读 profile。因此**任何 tier3 profile 值必然恒 50%**——本次 4 组全部恰好 120:120 正是此因，不能据此断言"钩子无效"。
3. **profile_sweep `--cluster` 传输缺陷**：工具生成 `--on 1`，而 `arena_core.setFlag` 每座位把同一 env 覆盖成 `'1'/'0'`；`resolveV*Profile()` 读到非 JSON 回退默认 → 集群路径 real A/B 实为空对照。必须把候选 JSON 本身作为 `--on` 值（或用专用按座位注入通道）才能真正注入。
4. **配置漂移**：`dsh.experiments.json` 里 `profile-override-v1/v2` 写 `control:true`，但生成物 `dsh.cluster.json` 的 `experiments.active` 未包含这两条 → cluster 视为 unknown（`control=false`），`--control` 门禁被拒；且账本声明 `probe=false/minPairs=0`，归属自检会跳过。**这两个 flag 目前没有门禁保护**。
5. **正面证据（tier4）**：用已知会改变决策的 `topK=1` 走修正传输（`--on '{"topK":1}'`），tier4 40 对 → **38.8%（31:49）**，显著非 50%，证明 env 注入 → 决策 → 胜率这条链路是通的。**底盘可用，只是必须在 tier4/5 上跑。**

**是否值得上 400 对：暂不值得为 rankFirst 上 400 对。** tier3 下任何值都是数学上的空对照；应先修 `--on` 传输 + 把扫描改到 tier4/5，再用 400 对验证真正有决策信号的键（topK、rolloutPolicy、blockOppLeftMax）。

---

## 1. 环境与前置门禁（只读）

| 项 | 结果 |
|---|---|
| `node tools/check_experiments.mjs --strict` | **通过**：账本 44 条 / 权威清单 39 flag，自洽、env 一致、report 文件存在，exit=0 |
| `cluster --probe`（7 节点） | 全部在线：本机proot、WSL(i7)、Pixel6Pro（LAN 超时→跳板回退成功）、恒创云HCX、腾讯云Win、腾讯云TC、P50Pro |
| Node | v24.22.3（proot 本机） |
| 工作区 | 跑数前后 `git status --short` 为空（未改仓库文件；报告除外） |

---

## 2. Probe：flag 是否生效（关键判定）

### 2.1 钩子物理证据（独立 /tmp 脚本，不进仓库）

`/tmp/dsh_profile_hook_verify.mjs`，用测试同构的 `mkGame`（`finishRank={0:1,2:3}`）直接调 `resolveV1Profile()/resolveV2Profile()` 与 `payoff()`：

| 场景 | v1 rankFirst | v1 payoff | v2 rankFirst | v2 payoff |
|---|---|---|---|---|
| 无 env（冻结默认） | 100 | 100 | 100 | 100 |
| V1 env `rankFirst=7` | **7** | **7** | 100 | 100 |
| V2 env `rankFirst=7` | 100 | 100 | **7** | **7** |

→ **钩子读 env 并改变 payoff，v1/v2 各自独立，默认无 env 逐字节等价**。

### 2.2 决策层按座位探针（probeA / probeB）

`/tmp/dsh_profile_e2e_probe.mjs` 用真实 `runGame(seed=12345, tier3, v1, teamFlag)`，109 次按座位写 env，探针记录：

- probeA（偶座，env=`{"payoff":{"rankFirst":7}}`）→ `rankFirst=7`
- probeB（奇座，env=`'0'`）→ `rankFirst=100`
- 单局内出现两种不同 rankFirst：`distinctRankFirst=[7,100]`，胜者 seat=3，err=null

→ **flag 在真实对局按座位被正确写入并被 resolve 读到，不是死 flag**。

### 2.3 传输缺陷（probe 暴露的真问题）

- 按任务给定命令形态（`GD_MCTS_PROFILE_V1='{"payoff":{"rankFirst":7}}' node tools/ab_collide.mjs --flag GD_MCTS_PROFILE_V1 --on 1`）：40 局 → **50.0%（20:20）**。
  根因：`profile_sweep.mjs` 的 `clusterCommand()` 固定 `--on 1`，而 `arena_core.setFlag()` 把 `process.env[flag]` 逐座位覆盖为 `'1'/'0'`；`resolveV*Profile()` 对非 JSON 值 `JSON.parse` 失败 → 回默认。**集群路径 = 空对照**。
- 修正传输（把 JSON 直接作为 `--on` 值，`--on '{"payoff":{"rankFirst":7}}'`）：60 对（120 局）→ 仍 50.0%，但此时探针已证明 profile 真被消费（见 2.2），50% 来自 tier3 不读 profile（见 §4），不是传输问题。

### 2.4 集群门禁状态

`cluster --task ab --flag GD_MCTS_PROFILE_V1 --control` 实测：`CONTROL 拒绝：GD_MCTS_PROFILE_V1 声明 control=false（非 50% 门禁实验）`，exit=2。
根因：生成物 `dsh.cluster.json.experiments.active` 未包含 profile 两条声明（仅 19 条，profile 未重生成进去）；cluster 按 unknown 处理 → control=false、probe 默认 true 但账本声明 `probe=false/minPairs=0`，归属自检也会跳过。**跑数前无自动门禁拦截，需人工确认。**

---

## 3. 四组探路 A/B 数据（tier3，120 对 / 240 局，2026-12-16）

传输：修正版 `--on '<JSON>'`（见 §2.3），引擎按任务指定；统计口径 `rate=highWin/N`，95% CI `rate±1.96√(0.25/N)`，N=240。

| engine | key | value | rate | 胜负比 (ON:OFF) | CI95 | verdict | 耗时 | errs |
|---|---|---|---|---|---|---|---|---|
| v1 | payoff.rankFirst | 60 | 50.0% | 120:120 | [43.7%, 56.3%] | inconclusive | 11.3s | 0 |
| v1 | payoff.rankFirst | 120 | 50.0% | 120:120 | [43.7%, 56.3%] | inconclusive | 12.3s | 0 |
| v2 | payoff.rankFirst | 60 | 50.0% | 120:120 | [43.7%, 56.3%] | inconclusive | 7.7s | 0 |
| v2 | payoff.rankFirst | 120 | 50.0% | 120:120 | [43.7%, 56.3%] | inconclusive | 6.0s | 0 |

四组全部精确 50.0%——这不是采样噪声，而是结构性空对照（见 §4）。

### 3b. 修正键后的真实集群数据（敏感键 topK，tier4，7 节点）

按主控要求改用 T3 单测已证「改值→行为变」的 `topK`（决策差分探针 `/tmp/dsh_keydiff_probe.mjs`：`topK 1→2` changed=**true**，出单张 ♠K → 出 5 张顺子；`rankFirst 100→7` changed=false，与 lead 独立复现一致），跑 1 组真实集群：

| engine | key | value | tier | games | rate | 胜负比 | 节点 | 耗时 | errs |
|---|---|---|---|---|---|---|---|---|---|
| v1 | topK | 1 | 4 | 60 对 / 120 局 | 50.0% | 60:60 | 7（含跳板回退 Pixel6Pro） | 241.2s | 0 |

命令：`GD_MCTS_PROFILE_V1='{"topK":1}' node .../cluster.mjs --task ab --games 60 --tier 4 --engine v1 --flag GD_MCTS_PROFILE_V1 --on '{"topK":1}' --spec profile-override-v1 --no-selfcheck`

**这组 50% 不是"键不敏感"，而是集群传输缺陷造成的假空对照**——见 §4c。同键同值在本地内核直传（不经 shell 字符串）为 38.8%（31:49，§4），两者矛盾正好暴露缺陷。

---

## 4. 根因 A：tier3 不读 profile（决定性证据）

- `games/guandan/engines/shared/decision_base.js` CFG：
  - tier3：`{ mode:'decomp', ..., endgame:true, ... }` — **无 `mcts:true`**
  - tier4/5：`mcts:true, mctsWorlds:25, mctsBudget:80`
- `v1/decision.js:219` / `v2/base.js`：`resolveV*Profile()` 只在 `if (cfg.mcts) { ... }` 分支内作为 `opts.profile` 传入 `mctsDecide()`。
- ⇒ tier3 全程走启发式路径，profile 六键从未被读取；`rankFirst=60/120` 与默认 100 在 tier3 下**逐字节等价**，恒 50% 是必然。

**反证（tier4，MCTS 启用）**：同修正传输跑已知会改变决策的 `topK=1`：

| engine | key | value | tier | 对局 | rate | 胜负比 | errs |
|---|---|---|---|---|---|---|---|
| v1 | topK | 1 | 4（MCTS 开） | 40 对 / 80 局 | **38.8%** | 31:49 | 0 |

→ 同一条 env→profile→决策→胜率链路在 tier4 本地直传时明显偏离 50%（topK=1 收窄候选集，决策可见地变，与 `mcts_profile.test.js:286-307` 一致）。**证明钩子 + 本地内核 + 统计链路可用；tier3 恒 50% 是扫描配置错误，不是钩子失效。**

### 4b. 根因 B：探路键 `rankFirst` 对决策不敏感（主控独立复现）

- 我的决策差分探针（`/tmp/dsh_decision_diff_probe.mjs`，lead/follow 两场景）与 lead 独立运行一致：`rankFirst=100→7` 的 `changed` 均为 **false**。
- 另一探针 `/tmp/dsh_keydiff_probe.mjs`（11 候选场景）：`topK=1→2` **changed=true**；`blockOppLeftMax=3→1` 在构造场景下 changed=false（该场景未触发必压差异，不等于全局不敏感）。
- ⇒ `payoff.rankFirst` 虽在 payoff 口径上 100→7 生效（§2.1），但 rollout 中很少出现"一手走完/一游"的终局评分切换，**对 MCTS 决策几乎无影响**。它是验证钩子"值进得去"的好键，但不是验证"信号出得来"的好键。

### 4c. 根因 C：集群路径双重传输缺陷（本轮最终卡点）

1. **`profile_sweep.mjs` 硬编码 `--on 1`**（`clusterCommand()`）：`arena_core.setFlag()` 逐座位把 `process.env[flag]` 覆盖成 `'1'/'0'`，`resolveV*Profile()` 读到非 JSON → 回默认 → 空对照（§2.3）。
2. **即便手工传 JSON 作为 `--on`，`cluster.mjs` 仍会破坏 JSON**：`bin/cluster.mjs:728` 把 `{{on}}` 未经 shell quoting 拼进远端命令串：
   ```js
   const raw = `cd ${n.dir} && ${env} ${n.nodeBin} ${task.worker} ${renderTemplate(task.argTemplate, vars).join(' ')}`;
   ```
   远端 shell 把 `{"topK":1}` 的双引号吃掉，worker 实际收到 `{topK:1}`（非法 JSON）→ `resolveV1Profile` 只 warn 并回默认 → **两臂逐字节等价、恒 50%**。最小复现：
   - shell 传入值 `[{topK:1}]` → `topK=5` + `非法 JSON，回默认` warn；
   - 直接 argv（本地 `ab_collide` 单引号传 `'{"topK":1}'`）→ `topK=1`，tier4 40 对 38.8%(31:49)。
3. 修法：`cluster.mjs` 对含空格/引号的 argTemplate 变量做 shell 转义（如 `JSON.stringify(String(v))` 单引号包裹），或把 profile JSON 走 base64/专用按座位注入通道，避免复用 `AB_FLAG='1'|'0'`。

---

## 5. 判定与建议

| 问题 | 回答 |
|---|---|
| 钩子是否生效？ | **是**。payoff 100→7、按座位 distinct `[7,100]`、本地 tier4 topK=1→38.8%。 |
| flag 是死 flag 吗？ | **不是**。但三组原因让本轮全部跑出 50%：tier3 不读 profile、rankFirst 决策不敏感、集群 shell 破坏 JSON。 |
| `profile_sweep --cluster` 能直接真跑吗？ | **不能**。硬编码 `--on 1` + `cluster.mjs` 无引号拼接，双重缺陷都导致空对照。 |
| 4 组探路能下棋力结论吗？ | **不能**。tier3 恒 50%，verdict 全部 inconclusive。 |
| 集群 topK=1 那组能下结论吗？ | **不能**。50.0% 是无引号拼接造成的假空对照（本地同键 38.8%）。 |
| 底盘是否可用？ | **底层可用，扫描链路不可用**：钩子/决策/统计链路已证真（本地 tier4 topK=1 非 50%）；集群透传与 tier 配置、键选择都需修。 |
| 是否值得上 400 对？ | **不值得**（当前集群隧道出来必是 50%）。先修 §4c 两处传输缺陷 + tier 改 4/5 + 换敏感键（topK/rolloutPolicy），再谈 400 对；rankFirst 不敏感，不建议做棋力 A/B 主键。 |

**最重要的教训**：验证"工具底盘能出信号"时，恒 50% 不能只看"钩子读没读 env"，必须三层都证：①值进 profile（payoff 单测）；②值改决策（同 seed 决策差分 changed=true）；③值经 A/B 传输到两臂仍不同（探针 distinct + 小样本非 50%）。本轮前两层（对敏感键）成立，第三层在集群路径失败。

### 给主控的修复清单（本代理未改）

1. `tools/profile_sweep.mjs:clusterCommand()`：`--on` 传候选 JSON 而非 1，且不要把 profile 走 `AB_FLAG='1'|'0'` 的按座位覆盖通道。
2. `/root/workspace/dsh-cluster/bin/cluster.mjs:728,:892`：对 `argTemplate` 变量（尤其 `--on`）做 shell 转义（如单引号包裹 + 内部 `'` 转义）；或把 profile JSON 改走 base64 / 专用按座位注入通道。
3. 重生成 `dsh.cluster.json` 的 `experiments.active`，纳入 `profile-override-v1/v2`；评估把 `control=true`、`probe/minPairs` 给非空值以启用门禁（当前账本 `probe=false,minPairs=0` 是工具底盘声明，与 A/B 专用 spec 应分开）。
4. profile sweep 默认/文档 tier 从 3 改为 4 或 5；或在工具内 fail-fast 拒绝 `--tier<4`（profile 只在 MCTS 分支被读）。
5. 探路键从 `payoff.rankFirst` 换成 `topK` / `rolloutPolicy`（已证决策敏感）；`rankFirst` 只作钩子管道自检，不作棋力主键。

---

## 6. 复现命令（只读）

```sh
cd /root/workspace/MUSE/guandan/muse-games
node tools/check_experiments.mjs --strict
node /root/workspace/dsh-cluster/bin/cluster.mjs --root $PWD --probe
node /tmp/dsh_profile_hook_verify.mjs            # 钩子物理证据
node /tmp/dsh_profile_e2e_probe.mjs               # 按座位 probeA/B
# 4 组（修正传输）
for eng in v1 v2; do for val in 60 120; do
  flag="GD_MCTS_PROFILE_$(echo $eng|tr a-z A-Z)"
  node tools/ab_collide.mjs --games 120 --tier 3 --flag "$flag" \
    --on "{\"payoff\":{\"rankFirst\":$val}}" --engine "$eng"
done; done
# tier4 反证
node tools/ab_collide.mjs --games 40 --tier 4 --flag GD_MCTS_PROFILE_V1 \
  --on '{"topK":1}' --engine v1
```

> 所有数据来自 2026-12-16 实跑；未编造。脚本在 `/tmp`，未进入仓库。
