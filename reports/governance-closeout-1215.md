# 掼蛋治理收尾报告（2026-12-15 晚）

> 会话主题：flag 反向扫描、账本/报告一致性、文档同步。工作目录 `muse-games`，当前 HEAD `42efa8d`。
> 只改边界内文件；未提交、未碰生产端口/远程主机/集群；授权免问。

## 一、改了哪些文件

| 文件 | 改动摘要 |
|---|---|
| `tools/check_experiments.mjs` | 新增反向 flag 扫描、账本 report 未跟踪 NOTE、dsh.cluster env 一致性门禁；统一自述数字口径 |
| `dsh.experiments.json` | `$comment` 补口径统一与「新报告须随账本一并提交」注记（flag 条目/权威清单条目保留未删） |
| `dsh.cluster.json` | envPassthrough 删退役四项、补 `GD_MCTS_LEAD_TOPK`；`diff.retiredInWhitelist` 清空；`$comment` 标手工同步 |
| `.gitignore` | 追加 `__pycache__/`、`*.pyc`（未删 `tools/__pycache__/` 目录，只从 git status 消失） |
| `docs/INDEX.md` | HEAD `af6c99d`→`42efa8d`、`?v=1797315136943`→`1797318732157`；v3 状态改为指向单一来源 + 负向结论 |
| `docs/guanlan-03-axes.md` | v3「灰度可选/待观察」→「400 对 A/B 44.8% 显著负向，默认 v1，保留但不建议启用」；100 对让权补丁 37% 无正向已 revert（HEAD 42efa8d） |
| `docs/guanlan-06-reports.md` | 新增「2026-12-15 新增」表，登记 1215 系列 5 份 + 会话1-5 四份报告，附提交注记 |
| `docs/L1-HANDOFF.md` | `_verify_det.mjs`→`check_determinism.mjs`；两处公网 IP→`<主机别名>`；§7 引擎轴 v3 状态同步 |
| `docs/guandan-l0-governance.md` | §11.3 标题改「首扫+统一口径」；写清 34 flag / 39 条（28 active+11 retired）/ 5 清单外；分类说明对齐 |
| `reports/v3-ab-final-1215.md` | 加「被承接报告须随账本一并提交」注记 |
| `reports/value-net-mcts-infeasible-1215.md` | 加「mcts-perf-closeout 须随账本一并提交」注记 |
| `reports/v3-multinode-ab-launch-1215.md` | ufw 放行清单与验证 host 的公网 IP 脱敏为 `<主机别名>` |
| `reports/decoupling-impact-1210.md` | 同步工作树命令里的公网 IP 脱敏为 `<主机别名>` |

## 二、每条修法与验证

### P1 · 反向 flag 扫描（`check_experiments.mjs`）
- 从 `games/` + `platform/` 生产源码提取所有 `process.env.GD_*`：支持点号 `process.env.GD_X` 与方括号 `process.env['GD_X']`/`process.env[三元]`/动态选择（如 `v2.js` 的 `name==='compo'?'GD_V2_COMPO':'GD_V2_ROLE'`）。
- 跳过注释/自述行（含历史退役说明、用法示例），去掉行尾 `//` 注释再提取，避免「提及退役 flag」误报。
- 与 `AUTHORITATIVE_FLAGS ∪ 账本已登记 flag ∪ NON_EXPERIMENT_ENV` 比对，未登记默认 **WARN**、`--strict` 升为 **FAIL**（保守：宁可 warning 不误报）。
- `NON_EXPERIMENT_ENV` 白名单（有注释说明）：`GD_DECIDE_HOST/PORT/URL`（v3 HTTP 决策服务连接配置）、`GD_MCTS_ADMIN/PORT`（P1-B 本地 127.0.0.1 预算管理钩子）——均非实验开关，不进账本。
- **自检**：临时副本给 `games/guandan/tribute.js` 追加 `process.env.GD_UNREGISTERED_SELFTEST`，`--strict` 正确报 `BAD 源码出现未登记 flag ...`（exit 1），非 strict 报 WARN（exit 0）；已恢复原文件，无残留。

### P1 · 账本 report 一致性
- 原本已有 `existsSync` 存在性检查（当前工作区存在即通过）；新增 `git ls-files --error-unmatch` 检测仓库内 report 是否已跟踪，未跟踪则 NOTE 提醒「须随账本一并提交」（不计失败）。仓库外 `../reports/*` 历史归档不判跟踪，降噪。
- 账本/相关报告均加「这些 report 需随账本一并提交」注记，`GD_MCTS_LEAD_TOPK` 条目与权威清单项保留未删。

### P1 · dsh.cluster.json 同步
- 生成器 `scripts/generate_cluster_config.mjs` 依赖 `/root/workspace/dsh-cluster/config/tasks.json` 手写白名单，算法是 `并集(手写白名单, activeFlags)`；F2 裁决声明「不删手写白名单」，因此**仅运行生成器无法移除 retired 四项**（dry-run 实测仍含四项，但会补 `GD_MCTS_LEAD_TOPK`）。按主控指示手动同步：
  - `bench`/`ab`/`experiment` 各删 `GD_BOMB_TIMING`/`GD_EG_MAX4`/`GD_ROLLOUT_MULTI`/`GD_V2_EG2`，补 `GD_MCTS_LEAD_TOPK`（28→25、30→27、30→27）；
  - `egbench` 删 `GD_EG_MAX4`/`GD_V2_EG2`，补 `GD_MCTS_LEAD_TOPK`（24→23）；
  - `gen` 仅 `GEN_*`，未改；`diff.retiredInWhitelist` 清空。
- 一致性门禁（放 `check_experiments.mjs`）：对 `runner ∈ {ab,bench,experiment}` 的 task，envPassthrough 不得含任何账本 retired flag，且必须覆盖所有 active 实验型 flag（pairing≠none、selfcheck.minPairs 非空）。实测修前报 18 项、修后归零。

### P2 · `.gitignore`
- 追加 `__pycache__/`、`*.pyc`；`tools/__pycache__/` 目录保留在磁盘，git status 已不再显示。

### P2 · 文档同步
- HEAD / 前端 `?v=` 取实测值（`public/` 现为 `1797318732157`），INDEX 不再复制三轴状态，只指向 `L1-HANDOFF.md` §7 与 `guanlan-03-axes.md`。
- v3 三处（INDEX / axes / HANDOFF §7）统一到「A/B 44.8% 显著负向，默认 v1，保留但不建议启用；让权补丁已 revert（HEAD 42efa8d）」。
- 报告索引补 9 份 1215 系列/会话成果；`L1-HANDOFF.md` 修正已删脚本引用。
- §11.3 数字口径统一：门禁权威清单 **34** 个独立 flag（治理 33 + EG_MAX4），账本 **39** 条（28 active + 11 retired），清单外补充登记 5 个 NOTE；旧「20组/22flag/23组/25flag/33flag」自述全部改为指向实测口径。

### P2 · 基线门禁口径（**仅标注，未改代码**）
- `tools/baseline.mjs` 用 40 局做断言，但 `docs/baseline-trend.jsonl` 实测：40 局 52.5%/55.0% 均 FAIL ±5；120 局 40.0% 也 FAIL。40 局守不住 ±5，建议改为「40 局只做冒烟（`--no-assert`），断言门槛改 ≥120 局」（120 局同批 40.8% PASS）。
- **边界限制**：本次 `tools/` 下只允许改 `check_experiments.mjs`，`baseline.mjs` 未动。建议主控授权后另开会话执行。

### P3 · 公网 IP 脱敏
- 边界内处理：`docs/L1-HANDOFF.md`（2 处 SSH 命令）、`reports/v3-multinode-ab-launch-1215.md`（ufw 放行 3 个 IP + 验证 host 1 个）、`reports/decoupling-impact-1210.md`（1 处），具体 IP 均替换为 `<主机别名>`，端口保留。无令牌/密码泄露。
- 边界外未做（仅报告标注）：`docs/guandan-04-platform.md:12`、`docs/guandan-l1-archive.md:180`、`tools/_p6_http_backfill.sh:5` 仍有公网 IP+端口放行清单，需主控另行授权处理。

## 三、门禁结果

| 门禁 | 结果 |
|---|---|
| `node tools/check_experiments.mjs --strict` | **全绿**（exit 0；账本 39 条 / 权威 34 flag；5 条 NOTE 为清单外补充登记 + 1 条未跟踪 report 提醒） |
| `npm test` | **全绿**（node --test 192/192 pass；契约 14/14；L0 模块 16/16；experiments 门禁 exit 0） |
| 反向扫描自检 | 通过（人为未登记 flag：strict FAIL / 非 strict WARN，已恢复源码） |
| cluster 一致性门禁 | 修前 18 项 FAIL → 修后 0 |

## 四、因边界未做 / 待主控

1. `tools/baseline.mjs` 断言门槛（需授权改 `tools/` 下其他脚本）。
2. `docs/guandan-04-platform.md`、`guandan-l1-archive.md`、`tools/_p6_http_backfill.sh` 的 IP 脱敏（超出边界）。
3. `/root/workspace/dsh-cluster/config/tasks.json` 手写白名单仍含 retired 四项（超边界）；本次只处理了生成物 `dsh.cluster.json`，**下次重跑生成器会重新引入 retired 四项**。建议主控授权后同步清理源头白名单，或调整生成器 F2 裁决让 `envPassthrough` 排除 retired。
4. 未执行 git commit；未碰生产端口/远程主机/多机集群。

## 五、`git diff --stat`（边界内文件）

```
 tools/check_experiments.mjs       | ~100 +++++++++++++++++++++++++---
 dsh.experiments.json              |   2 +-
 dsh.cluster.json                  |  46 +++++-----------
 .gitignore                        |   4 ++++
 docs/INDEX.md                     |  14 +++++---
 docs/guanlan-03-axes.md           |  28 +++++++-----
 docs/guanlan-06-reports.md        |  18 +++++++++
 docs/L1-HANDOFF.md                |   8 ++---
 docs/guandan-l0-governance.md     |  18 ++++++----
 reports/v3-ab-final-1215.md       |   1 +
 reports/value-net-mcts-infeasible-1215.md |  1 +
 reports/v3-multinode-ab-launch-1215.md    |   4 ++--
 reports/decoupling-impact-1210.md |   2 +-
 reports/governance-closeout-1215.md | 新增（本报告）
```
（精确数值以工作区 `git diff --stat` 为准。）
