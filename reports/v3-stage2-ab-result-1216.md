# v3 潜渊 阶段2 · S6/S7：400 局历史 A/B 结果与决策（2026-12-16）

## 一、A/B 结果（集群，GD_V3_HISTORY=1）

- 任务：`dsh-cluster --task v3ab --games 400 --tier 5 --engine v3@v1 --nodes WSL,TC,Win`（新增集群任务，见 §三）
- 口径：tier5 同档、`v3@v1` 配对镜像（偶座 v3/奇座 v1，swap 翻转），同 seed
- 结果：**v3(A) 胜率 92.3%（369:31），err=0**，3 节点并行 1337.9s
- 统计：n=400, p=0.9225, 95%CI [89.6%, 94.9%], z=16.90, p≈0（双侧对 50%）
- 分片核对：25 段 × 16 局 = 400 局，start=0,16,…,384，无重叠全覆盖；每段 games/highWin/lowWin/errs 汇总 exactly 400/369/31/0

## 二、验收自检

| 检查 | 结果 |
|---|---|
| 空对照 `v1@v1`（20 局） | 45.0%（9:11）—— n 小在噪声带内，非恒 50% 假对照 |
| 归属镜像 `v1@v3`（6 局） | v3(A) 归属 0%（0:6）→ 与 v3@v1 互补（换到 v1 之后仍输）→ **归属正确** |
| 基线对比 | 空历史基线 44.8%（p=0.036 负向）→ 历史喂入后 **+47.5pp**，落在 guandan-rl 自称「对规则对手 91%」的合理区间 |
| 规则合规 | err=0；sanitizeMove（identify + canBeat 双校验）仍在位，非法动作回退 v2 |
| 等价性 | GD_V3_HISTORY=0 显式关闭时 payload 与旧版逐字节等价（v3.test.js 断言） |

## 三、为用集群新增的设施（最小改动）

| 改动 | 文件 | 内容 |
|---|---|---|
| 新增集群任务 | `dsh.cluster.json` `tasks.v3ab` | kind=range / runner=ab（复用 runAB 管线，flag 为空跳过 flag 门禁）/ worker=`tools/v3_vs_v1_arena.mjs` / unit=1 / argTemplate `--start --count --tier --engine {{extraArgs}}` / envPassthrough 含 `GD_V3_HISTORY` + `GD_DECIDE_*`（= ab 清单 + 3 个 v3 连接参数） |
| 聚合字段别名 | `tools/v3_vs_v1_arena.mjs` | 输出增 `highWin`(=aWin)/`lowWin`(=bWin)，与 runAB 聚合口径一致 |
| 节点说明 | — | 只有 WSL / TC / Win 能直连 HCX:7101（ufw 白名单 3 个 IP + 云安全组）；P50Pro/本机 proot（IPv6 出口）不通；HCX 自己也连不上自己的公网 IP（ufw 未放行自身公网），所以统一 `GD_DECIDE_HOST=149.30.242.156` + `--nodes WSL,TC,Win` |

## 四、S7 决策：**采纳并默认开**

- 判据（阶段2 预案）：CI 不跨 50% 且显著 >50% 才采纳 → 满足（CI[89.6,94.9]，p≈0）
- **处置（2026-12-16 用户拍板「好」）**：`resolveV3History` 判据改为 `env.GD_V3_HISTORY !== '0'` → **未设 env 默认开（带历史）；`GD_V3_HISTORY=0` 显式关闭**（回到空历史逐字节等价，可复现对照）。
- 同步：v3.test.js 断言翻转（默认开 / =0 等价）、账本 `v3-history` default 由 0→1 + 结论注明「默认开」、v3.js 注释与报告同步。
- 生产生效：已部署本批代码 + 同步 HCX 的 `~/guandan-rl/gd_decide_server.py` 副本。
- 账本更新：`v3-history` conclusion 写结论 + A/B 数字 + CI；status 保持 `active`（未退役）。
- 报告：本文件 + `reports/v3-stage2-history-1216.md`（S0–S5 全过程）已落纸。

## 五、收尾（2026-12-16 已执行）

1. **已部署**：提交 `2de4d10` → HCX `deploy.sh` → **23/23 公网验证通过**，HEAD 一致、
   进程启动时间 `2026-12-16T05:44:26Z`（13:44 CST）晚于提交；线上 `v3.js:128`
   `resolveV3History` 已是 `env.GD_V3_HISTORY !== '0'`（默认开）；7001/7101 两服务健康。
   HCX `~/guandan-rl/gd_decide_server.py` 与仓库 `tools/gd_decide_server.py` 部署前 diff 一致。
2. Rust fork 债务（遗留，未处理）：`py.rs` 第二次 fork（last_move + 5 参数），只有 `.bak-s1`，
   无 git 分支；下次重装/升级需重做 patch。
3. `HIST_LEN=128` / 模型 `hist_len=96` 截断；node 侧未裁剪（正常对局 <100 条，极端长局留意）。
4. A/B 只在 tier5 跑、对手是 v1（不是 v2）；tier3/4 与对 v2 强度未测（v3 主路径为 RL，不依赖 tier）。
5. 生产 `engineDefault` 仍是 v1：`GD_V3_HISTORY` 默认开只是让 v3 被选到时走带历史路径，
   不等于把 v3 设为默认引擎。
