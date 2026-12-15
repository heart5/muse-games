# MCTS P0 结构健壮性收尾（2026-12-16）

> 依据 reports/mcts-optimization-roadmap-1216.md 的 P0 清单实施。零行为变化、免 A/B（治理铁律15），全部逐字节等价。代码已随 `03160c9` 推送。

## 一、完成的 5 项

| 项 | 内容 | 落点 |
|---|---|---|
| ① profile schema 校验 | 新增 `mcts_profile_schema.js`（`normalizeMctsProfile`/`validateMctsProfile`），`resolveProfile` 接入；合法 profile 恒等，非法 rolloutPolicy/topK/payoff/blockOppLeftMax 逐项回退默认 | mcts.js:20/69、schema 新文件 |
| ② 补测试缺口 | topK 真反证（11 候选，topK=1 出单张♠K、topK=2 出 5 张顺子）；rolloutPolicy spy 反证（tier2/tier3/greedy 分流）；单元确定性（同 seed 两次逐字节一致）；默认一致性锁定（三处同源 `MECH_DEFAULTS.maxSteps`） | mcts_profile.test.js（+12 例，共 22） |
| ③ 清死代码 | 删未用 `setRng` import、`cheapMove` 的 `oppLeft+void`；机制默认常量集中 `MECH_DEFAULTS`（worlds50/maxSteps40/seed20261130/illegalScore−1000，标注"机制非性格"）；rollout 签名默认 80→40 统一 | mcts.js:16/56/398-407/582 |
| ④ env 集中 | `resolveEnvConfig(env=process.env)` 统一 4 处 env 直读（LEAD_TOPK/PASS_SAME_WORLD/TIME_BUDGET/FIXED_BUDGET），导出供测试免子进程 | mcts.js:127-139/146/158/256/281 |
| ⑤ 可插拔插槽 | payoffFn/rolloutFn/passEvaluator 注入点，默认=现函数 | mcts.js:603/666/799/834 |

## 二、验收（主控独立复跑 + 实施会话报告一致）

- 专项三文件：`node --test mcts_profile/mcts_pass_world/mcts_time_budget` → **30/30** 通过。
- `npm test` → **246/246**（基线 235 + 新增 11 顶层测试）；契约 **14/14**、L0 模块 **16/16**、实验账本自洽（42 条 / 37 flag）。
- 确定性门禁 `check_determinism --groups` → **12/12** 组两次逐字节一致。
- **逐字节等价证据**：按 `mcts_profile.test.js:29-42` BASELINE 口径（seed=777/worlds=12/maxSteps=12，setRng(()=>0.5)）采集决策3线+排名2档+payoff6口径，覆盖不传/DEFAULT/v1/v2 四路 profile。改动前后快照 SHA256 完全相同：`428cc429…d1941`。

## 三、状态

- 代码提交 `03160c9`（含 P0 全部改动，已推送）；本地/远端 HEAD 一致。
- 纯结构性修复，**未改默认行为、未改棋力、无需 A/B、无需部署**（生产仍为 `4b808e2` 的固定逻辑，本次改动尚未上线——下批统一部署）。
- 未改 dsh.experiments.json / dsh.cluster.json（P0 不涉及新实验旗）。
