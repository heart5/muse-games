# profile sweep 底盘修复收尾（2026-12-16）

> 探路（reports/profile-sweep-probe-1216.md）定位了三个隐藏缺陷，F1/F2 修复并验证集群能出真数。本报告记录修复与验证结果。

## 一、三个缺陷（探路实跑定位）

1. **tier3 不读 profile**：`decision_base.js` CFG 只有 tier4/5 设 `mcts:true`；`resolveV*Profile()` 只在 `if (cfg.mcts)` 分支被调用 → tier3 任何 profile 值逐字节等价、恒 50%。
2. **rankFirst 决策不敏感**：payoff 改值（100→7）在领出/跟牌场景 changed:false；rollout 中很少触发"一手走完"。→ 验证钩子"值进得去"的好键，但不是"信号出得来"的好键；应用 topK/rolloutPolicy/blockOppLeftMax。
3. **集群传输双缺陷**：
   - `profile_sweep --cluster` 硬编码 `--on 1`，`arena_core.setFlag` 逐座位写 `'1'/'0'` → 非 JSON → 回默认 → 空对照。
   - `dsh-cluster bin/cluster.mjs` 4 处 `renderTemplate(...).join(' ')` 未经 shell quoting，JSON 双引号被远端 shell 吃掉（`{"topK":1}` → `{topK:1}`）→ JSON.parse 失败 → 空对照。
   - （附带）`profile-override-v1/v2` 未进 `dsh.cluster.json.experiments.active` → `--control` 被拒。

## 二、修复

| 仓库 | 文件 | 改动 |
|---|---|---|
| muse-games | tools/profile_sweep.mjs | `--on` 传候选 profile JSON 串；新增 `args` 数组避免 split 破坏 JSON；默认 tier 3→4；`tier<4` fail-fast（`--no-selfcheck` 放行）；本地 OFF 臂 `offValue=null`（删 env=冻结默认） |
| muse-games | tools/PROFILE_SWEEP.md | tier 默认 4、生效范围（仅 tier4/5）、`--on` JSON 传输、rankFirst 不敏感提示 |
| muse-games | dsh.cluster.json | `experiments.active` 纳入两条 profile 摘要、`activeFlags` 补两 flag |
| dsh-cluster | bin/cluster.mjs | 新增 `shellQuote`（POSIX 单引号转义）；4 处 argTemplate 渲染改 `.map(shellQuote).join(' ')` |

提交：muse-games `54a6889`、dsh-cluster `e227f42`（均已 push）。

## 三、验收

- 主控独立复跑：`npm test` 270/270、契约 14/14、L0 16/16、账本自洽、`check_experiments --strict` EXIT=0。
- sweep dry-run tier4 → `--on '{"topK":1}'`；tier3 → fail-fast EXIT=1。
- f2 自测：shellQuote 14 项 argv 往返 PASS（含空格/双引号/单引号/$HOME/反引号/换行），旧 bug 复现验证。

## 四、修复后集群验证（关键）

`node tools/profile_sweep.mjs --engine v1 --key topK --values 1 --games 60 --tier 4 --cluster`：

| 项目 | 修复前 | 修复后 |
|---|---|---|
| rate | 50.0%（假空对照） | **44.2%（53:67）** |
| errs | 0 | 0 |
| verdict | — | inconclusive（60 对 CI[35.2,53.1] 跨 50，样本不足） |
| 对照 | — | 本地同键 tier4 40 对 = 38.8%（31:49），方向一致 |

→ **集群路径现在能出真数**：`--on '{"topK":1}'` 经 shell quoting 正确到达节点，resolveV1Profile 解析生效，ON 臂真的被改。三层缺陷全部修复闭合。

## 五、结论与后续

- **底盘现在真实可用**：钩子生效（本地+集群均证）、传输修好（quoting+JSON）、tier 配置正确（4/5）、needed 键换敏感键。
- 60 对样本不足以断言棋力（CI 跨 50 → inconclusive），但验证目的已达成。
- **后续**：可对敏感键（topK/rolloutPolicy/blockOppLeftMax）跑 400 对 tier4/5 A/B 做真正棋力结论；v1/v2 各自 profile 调参。
- 本批工具修复已推送，**muse-games 代码改动尚未部署到生产**（生产仍 `751c3b3`；sweep 工具属离线工具，dsh-cluster 属集群调度器不在生产机）。是否部署由主控按用户确认决定。
