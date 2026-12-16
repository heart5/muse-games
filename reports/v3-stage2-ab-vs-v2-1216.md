# v3 潜渊 vs v2 谋定 · 400 局强度 A/B（2026-12-16）

## 一、结论

**v3 潜渊显著强于 v2 谋定**：tier5 同档配对镜像 400 局，v3 胜率 **90.5%（362:38）**，
err=0，95%CI [87.6%, 93.4%]，z=16.20，双侧 p≈5e-59。

至此三个引擎的强度关系明确：
- v3 vs v1：**92.3%**（369:31，`reports/v3-stage2-ab-result-1216.md`）
- v3 vs v2：**90.5%**（362:38，本报告）
- v2 vs v1：约 48.6%（合成，`guanlan-03-axes.md`）

v3 在带历史（`GD_V3_HISTORY` 默认开）路径下是**当前最强引擎**，且对两个对手胜率一致（~91%），
结果稳健。默认引擎目前仍是 v1（engineDefault 未改），是否切换待用户拍板。

## 二、口径与归属自检

- 任务：`dsh-cluster --task v3ab --games 400 --tier 5 --engine v3@v2 --nodes WSL,TC,Win`
- 口径：tier5 同档、`v3@v2` 配对镜像（偶座 v3/奇座 v2，swap 翻转），同 seed；`GD_V3_HISTORY=1`。
- 归属自检：
  - `v3@v2` 12 局小样本 = 83.3%（10:2），err=0
  - 镜像 `v2@v3` 8 局 = 12.5%（1:7），err=0 → 与正向互补，**归属正确**
- 正式跑：25 段 × 16 局，start=0,16,…,384 全覆盖无重叠；最终任务账本
  `plannedGames=400, doneGames=400, giveupChunks=0, status=ok`（新补丁的完整口径）。
  err=0。

## 三、过程：三个集群 bug 的暴露与修复

本次 A/B 因节点 SSH 抖动（ControlMaster 老化 + 跳板不稳）触发多轮续跑，
暴露了 `dsh-cluster` ab 管线的三个静默失败，均已修复（仓库 `/root/workspace/dsh-cluster`）：

| bug | 现象 | 修复 |
|---|---|---|
| ab 管线无节点自愈 keeper | 节点 SSH 一断永久退出、剩余段静默放弃；400 局只跑 96 局就 `task.end` | `fce98f6`：挂 `startPoolKeeper` + `node.dead/revive` 记账（与 experiment/bench/gen 管线一致） |
| 缺局不报错 | 无论跑满与否都记 `status=ok`，日志写「400 局」实际 96 局，极易误判 | `fce98f6`：`status=incomplete` + 缺局醒目提示 + `shard.giveup` 记账 |
| resume 配对错乱 | `loadResume` 只按 `node|attempt` FIFO 配对 shard.start/done，同节点同 attempt 领多段时完成顺序≠派发顺序 → 配错 start → resume 反复跑重复段、漏补真缺口 | `c57401f`：优先用 worker 自报的 `result.start`；新 `shard.done` 顶层带 start/count |

修复后最后一轮 resume 正确识别「已完成 304/400、剩 96 局」，只派发真缺口 304/320/336/352/368/384，
无重复段，顺利跑满。三个修复已在 Joplin ops `system-changelog.md` 12-16 条目登记。

## 四、数据可信性

- 账本累计 412 局（含早期重复段），**唯一覆盖 400 局**；最终聚合以最后任务的
  `task.end` 为准（362:38），不是简单的账本全量求和。
- 统计：n=400, p=0.905, 95%CI [87.6,93.4]（正态近似），双侧 z=16.20，p≈5.04e-59。
- 自检空对照 `v1@v1` 45.0%（20 局，噪声带内）、归属镜像互补，均支持结论。
- err=0；sanitizeMove（identify + canBeat 双校验）仍在位。

## 五、遗留与下一步

- 强度链已补齐：v3 > v2 > v1（v2 合成 ~48.6% vs v1）。
- 是否把 v3 设为默认引擎（engineDefault）待用户拍板；当前生产 engineDefault=v1，
  v3 需手选。生产 7001/7101 同机（无跨机网络依赖），REST 6s 超时 + sanitizeMove 兜底已在位。
- tier3/4 未验证（RL 不吃档位，优先级低）。
