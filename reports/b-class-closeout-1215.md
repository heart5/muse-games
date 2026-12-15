# A3 + B 类收尾（2026-12-15 深夜）

> 承接主控建议的 A3（重名串分彻底修）与 B 类（baseline 口径、cluster 源头）。纯工具/平台/前端边界，未碰 L0/L1 三引擎，未提交。

## 一、A3：publicState().seats 下发 userId（跨 L2/L3）

- `platform/lobby.js`：`publicState()` 两处 `seats.map`（:465 waiting/finished/paused 分支、:502 playing 分支）各加 `userId: s?.userId ?? null`（真人原值、AI 为 null）。
- `public/app.js` `fillResultTotals()`：所有座位（含队友/对手）有 user_id 且 s.userId 非空时按 userId 精确取历史总分，查不到不显示、不回退 nickname；老接口/AI 回退 byName；展示仍 esc。
- 新增 `platform/publicstate-userid.test.js`（2 条，覆盖两处分支）。至此重名串分问题彻底消除（A2 只修了当前用户座位）。

## 二、B1：tools/baseline.mjs 断言局数口径

- 新增 `MIN_ASSERT_GAMES = 120`；`result.games < 120` → `assertSkipped`（仅冒烟、不断言、exit 0）；`≥120` 保留原 ±5 断言与 FAIL exit 1 语义；`--no-assert` 在 ≥120 仍强制跳过。
- 依据：`baseline-trend.jsonl` 实测 40 局两次 FAIL（52.5/55.0）、120 局也有 40.0 FAIL——小样本噪声大。
- 自检（fake cluster）16 PASS：40 局不 assert、120 局 45.0 PASS、120 局 40.0 FAIL（diff 5.7）、--no-assert 强制跳过、文本提示语。未跑真实对局/集群。

## 三、B2：dsh-cluster 源头清理 retired flag

- 改 `/root/workspace/dsh-cluster/config/tasks.json`：4 个实验型 runner（bench/ab/experiment/egbench）的 envPassthrough 删除 4 个 retired flag（GD_V2_EG2/GD_BOMB_TIMING/GD_ROLLOUT_MULTI/GD_EG_MAX4），补 active 的 GD_MCTS_LEAD_TOPK。
- 生成器**不需改**：其逻辑为 `[手写白名单, ...账本 active flags]` 并集，源头清干净后重跑不再引入 retired；F2 裁决明确不自动删手写白名单，改生成器属大改，未做。
- dry-run 重跑产物 retired 命中 0、含 GD_MCTS_LEAD_TOPK；与现有 `dsh.cluster.json` 的 tasks 字段一致。未动生成物（会话6 手工补丁的摘要元数据差异不影响门禁）。

## 四、验收

- `npm test` 208/208，fail 0；契约 14/14；L0 模块 16/16；账本自洽（含 cluster env 一致）；`node --check` app.js/lobby.js/baseline.mjs 通过。
- 改动清单：muse-games 7 个 M + 3 个新测试 + 本报告；dsh-cluster 1 个 M（config/tasks.json）。两仓库均未 commit，未碰生产/远程/集群实跑。
- 三会话并行改同一文件（server.js/app.js）经复核无覆盖：A3 的 userId 段与 A1/A2 的 CSP/rankings 段共存。

## 五、遗留（C 类，待主控决策）

- `foundation/endgame.js:39` handKey 忽略花色（含万能牌时 memo 给错手数）——P1，影响 tier4/5 残局；修需 A/B。
- MCTS 时间预算 `Date.now()` 破坏确定性；`evalPass` 与 `mctsRank` rng 种子不同。
- 信念层 A/B 证据在 `/tmp/gd-*.json`，重启即失，建议固化到 reports/。
- 生产 dsh-cluster 源头已清，但生成物摘要元数据未刷新（纯生成器化重生成需授权）。
