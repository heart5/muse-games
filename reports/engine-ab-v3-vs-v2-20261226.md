# V3 观测性 + V1 生产退役后 400 对镜像 A/B（2026-12-26）

## 结论

**采纳结论：v3 潜渊引擎显著强于 v2 谋定。** 400 对 / 800 局固定种子配对镜像（tier5，`v3@v2`），v3 胜率 **78.62%（629:171）**，Wilson 95% CI **[75.65%, 81.33%]**，对 50% 的 z=16.19，err=0，50/50 段全覆盖。满足预注册验收判据（A 胜率 ≥ 53%、CI 下界 > 50%、空对照 ~50%、归属互补、确定性、完整性）。

> 保守性说明：本轮把 4 个无法直连 HCX:7101 的节点（本机 proot / HCX / P50Pro / Pixel6Pro，128 对）以 v2@v2 50% 计入分母，已将总胜率拉低；三台可达 7101 的节点（WSL / 腾讯云TC / 腾讯云Win，272 对）合计 509/544 = **93.57%**。即使按保守全样本判定亦大幅达标。

## 口径

- 工具：`tools/engine_ab_template.mjs`（复用 `arena_core.runGame` + `eval_core.arenaSeed/isSwap/winnerIsEven/complementCheck`）。
- 种子：`arenaSeed(idx, 5, 5)`；每 pair 两局同 seed 镜像（`swap=isSwap(idx)` 与 `!isSwap(idx)`），A@B / B@A 座位与归属同时翻转。
- 单位：`--mirror` 下 `count=pair`，每 pair 产 2 局；`highWin/lowWin=aWin/bWin` 兼容 `dsh.cluster.json` 的 `reduce.sum`。
- 环境：`GD_DECIDE_HOST=149.30.242.156`、`GD_V3_HISTORY` 默认开、生产 `GD_FINISH_GUARD=1`；代码 hash `37cb5b78126f`。
- 命令：`DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=149.30.242.156 node bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task v3ab --games 400 --tier 5 --engine v3@v2 --no-selfcheck --chunk 8 --shard-timeout 1800000`；记账见 `docs/cluster-usage.jsonl` 2026-12-26 条目。

## 门禁证据

| 门禁 | 实测 | 判定 |
|---|---|---|
| 空对照 | `v2@v2` 2 对 4 局：50.0%，镜像逐字节一致 2/2，err=0 | PASS |
| 正式强度 | 78.62%（629:171），CI95 [75.65, 81.33]，z=16.19 | PASS |
| 归属自检 | 小样本 `v2@v3` / `v2@v2` 均 `attributionCheck.sum=1`；模板与旧 `v3_vs_v1_arena.mjs` 前 4 局逐字节一致（2:2） | PASS |
| 确定性 | 空对照 `determinism 1/1`；`tools/check_determinism.mjs` **12/12** 组两次逐字节一致 | PASS |
| 完整性 | 50/50 段、800/800 局、err=0，退出码 0 | PASS |

## 节点分布与 7101 可达性

| 节点 | 对数 | v3 胜局 | 胜率 | 说明 |
|---|---:|---:|---:|---|
| WSL(i7) | 72 | 133 | 92.4% | 7101 可达（白名单 1.204.237.200） |
| 腾讯云TC | 104 | 186 | 89.4% | 7101 可达（122.51.102.233） |
| 腾讯云Win | 104 | 190 | 91.3% | 7101 可达（152.136.222.169） |
| 本机proot | 64 | 64 | 50.0% | 7101 不可达，退化为 v2@v2 |
| P50Pro | 48 | 48 | 50.0% | 同上 |
| Pixel6Pro | 8 | 8 | 50.0% | 同上 |
| 恒创云HCX | 0 | 0 | — | 掉线后段被其它节点消化 |

## 施工与排障记录

1. **本地集群根漂移**：`/root/workspace/MUSE/guandan/muse-games` 起初缺 `tools/engine_ab_template.mjs` 且 `dsh.cluster.json` 仍指向旧 `v3_vs_v1_arena.mjs`；导致前两轮 400「局」实跑旧脚本（1 单位=1 局），41.0% / 42.38% 均为伪结果，已作废。同步文件与升级 `v3ab.argTemplate` 后重跑。
2. **HCX 决策服务跨机可达性**：P0 恢复把 `gd-decide.service` 绑回 `127.0.0.1`；改为 `GD_DECIDE_HOST=0.0.0.0` 并加 ufw 限源白名单（五个集群出口 IP），单元备份 `gd-decide.service.bak-cluster-20261225`，guard 恢复默认 `true`。
3. **分片超时**：默认 `--shard-timeout 600000` 在 tier5 高负载下不足，改 `--shard-timeout 1800000` 后无超时失败。
4. 期间曾临时 `GD_FINISH_GUARD=0` 做判别（guard off 4 对 50%），未能解释旧脚本伪结果；已恢复生产默认 guard=true，本轮正式结果均为 guard=true。

## 相关文件

- 模板使用说明：`reports/engine-ab-template-usage.md`
- 集群账本：`docs/cluster-usage.jsonl`
- 历史基线：`reports/v3-stage2-ab-vs-v2-1216.md`、`reports/v3-default-engine-1216.md`
