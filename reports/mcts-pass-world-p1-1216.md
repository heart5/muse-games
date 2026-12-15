# P1-2 — MCTS「过 vs 出」采样世界不一致 bug 修复（flag 保护 + 集群 A/B）（2026-12-16）

> 会话主题：P1-2 · 改动限于 L1 共享工具层 `engines/shared/mcts.js`，默认行为逐字节等价；本轮只交付「带 flag 的修复 + A/B 数据」，是否启用由主控裁决。

## 一、根因（已实测定位）

`games/guandan/engines/shared/mcts.js`：

- `mctsRank`（:540）用 `makeRng(opts.seed ?? 20261130)` 采样 N 个世界，在每批世界上对候选「出牌」做 rollout 求平均收益。
- `evalPass`（:703，原）用 `makeRng((opts.seed ?? 20261130) ^ 0x9e3779b9)` 采样另一批世界，评估「过牌」收益。
- `decideMCTS`（跟牌分支）把两者的平均分直接比较来决定「出」还是「过」。

两批采样世界由不同 RNG 种子生成 ⇒  apples-to-oranges：「过」与「出」的收益在不同信息集上估计，比较被采样噪声污染。C2 诊断报告 `reports/mcts-sharing-diagnosis-1216.md` §五将此定性为纯 bug（非性格参数），并要求默认关 flag 单独立项、400 对 A/B。

## 二、修法（flag 保护，默认关）

新增实验开关 `GD_MCTS_PASS_SAME_WORLD`（默认 0，per-decision 读 env，供 mirror-seed 按座位切值）：

- **关（默认）**：`evalPass` 保留 `^ 0x9e3779b9` 异或种子采样路径，与改动前**逐字节等价**——保护既有 400 对结论与 v1/v2 当前强度；`mctsRank` 不收集任何世界、计算顺序零变化。
- **开（1）**：`mctsRank` 把本轮已采样的同一批 `worlds` 挂到返回数组上（与既有 `worldsUsed` 同模式），`decideMCTS` 把 `ranked.sampleWorlds` 传给 `evalPass` 直接复用；「过」与「出」在**同批世界**上算平均收益，消除跨世界采样噪声，且同 seed 完全可复现（未新增外生随机）。

实现要点：仅改 `evalPass` 的世界来源（复用已采样 worlds），rollout / payoff / 候选生成全部不变；`evalPass` 由私有函数改为 `export`（供回归测试直接验证）。`decideMCTS` 领出分支、`mctsRank` 评分循环在 flag 关时无任何新增操作。

## 三、改动文件

| 文件 | 改动 |
|---|---|
| `games/guandan/engines/shared/mcts.js` | 新增 `resolvePassSameWorld()`；`mctsRank` flag 开时挂 `sampleWorlds`；`decideMCTS` 跟牌分支传 `ranked.sampleWorlds` 给 `evalPass`；`evalPass` 支持复用 worlds 并导出 |
| `dsh.experiments.json` | 新增 `mcts-pass-same-world` 条目（status=active / category=active-research / pairing=mirror-seed / selfcheck.probe=true / engine=v1,v2 / tier=4） |
| `dsh.cluster.json` | 四个 `envPassthrough` 块加入 `GD_MCTS_PASS_SAME_WORLD`（手动同步，未跑生成器） |
| `tools/check_experiments.mjs` | `AUTHORITATIVE_FLAGS` 加 `GD_MCTS_PASS_SAME_WORLD` |
| `games/guandan/mcts_pass_world.test.js` | 新增 4 个回归测试（见下） |
| `reports/mcts-pass-world-p1-1216.md` | 本报告 |

`git diff --stat`（截至本轮，未 commit）：

```
 dsh.cluster.json                     |  4 ++++
 dsh.experiments.json                 | 28 ++++++++++++++++++++++++++++
 games/guandan/engines/shared/mcts.js | 30 +++++++++++++++++++++++++---
 tools/check_experiments.mjs          |  2 ++
 4 files changed, 61 insertions(+), 3 deletions(-)
```

（新增测试与本报告为未跟踪文件，不计入 `git diff --stat`。）

## 四、测试结果

### 4.1 新增回归测试 `node --test games/guandan/mcts_pass_world.test.js`（4/4 全绿）

1. flag 关（默认）：`mctsRank` 评分与 `evalPass` 均与「flag 恒 false 的原始算法副本」逐字节等价；`sampleWorlds` 不存在。
2. flag 开：`mctsRank` 评分不变（只影响过牌评估）；`sampleWorlds.length == worldsUsed > 0`。
3. flag 开：`evalPass` 分数改变且 `n == worldsUsed`——证明过牌收益确实在出牌所用的同批世界上计算。
4. flag 开：同 seed 两次结果逐字节一致（确定性）。

### 4.2 全套门禁（实跑）

- `node --test games/guandan/*.test.js`：**131/131 全绿**（原 127 + 新 4）。
- `npm test`：**全绿** —— 实验账本 41 条 / 权威清单 36 flag（治理 35 + EG_MAX4），`check_contract` 14/14、`check_l0_modules` 16/16、`check_experiments --strict` 账本自洽（report 存在、cluster env 一致）。唯一 NOTE：新报告未跟踪（本轮不 commit，符合预期）+ 5 个历史账本额外项（存量）。
- `GD_MCTS_PASS_SAME_WORLD=1 node tools/check_determinism.mjs --groups 6`：**6/6 全绿**，覆盖 naive/启发式/MCTS+信念/混合档，同 seed 两次逐字节一致。

## 五、A/B 验收（集群 v1，镜像 seed，400 对）

- 命令：`node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 3 --flag GD_MCTS_PASS_SAME_WORLD --on 1 --engine v1`
- 跑前 `--probe`：7 节点在线（本机 proot / WSL / Pixel6Pro / 恒创云HCX / 腾讯云Win / 腾讯云TC / P50Pro）；集群掉线节点不补局，跑后核对实际局数。

**结果**：

| 指标 | 值 |
|---|---|
| 实际局数 | 400 对 = 800 局（与请求一致，无缺局） |
| ON 胜 / OFF 胜 | 400 : 400 |
| 胜率 | **50.0%** |
| 95% CI | **[46.5%, 53.5%]**（p=0.5, n=800, ±1.96·√(p(1−p)/n)） |
| errs | 0 |
| 参与节点 | 6（本机 proot / WSL(i7) / Pixel6Pro / 恒创云HCX / 腾讯云TC / P50Pro；腾讯云Win 因过载跳过；Pixel6Pro LAN 不通回退跳板成功） |
| 耗时 | 58.2s |
| 代码版本 | 76f305acad0c |
| 归属自检 | 通过 ✅（本地 80 对，确认 flag 真实生效，非死 flag） |

**门槛**：≥53% 且 CI 下界 >50% 为正；≤47% 且 CI 上界 <50% 为负；否则 inconclusive（中性）。

**结论：inconclusive（中性）** —— 胜率 50.0%，CI [46.5%, 53.5%] 跨 50%，既不满足正收益门槛也不满足负收益门槛。同批世界修复未测出可分辨的棋力差异（在 tier3 v1 镜像碰撞下）。按任务约定，无论正负都**不改 flag 默认值（保持 0）**；是否启用由主控裁决。v2 走同一共享层但本轮未单独验证（A/B 只测 v1）。

> A/B 结论无论正负都**不改 flag 默认值**；v2 走同一共享层但本轮未单独验证（A/B 只测 v1），由主控裁决是否启用及是否补 v2 验证。

## 六、架构纪律与风险

- 不动 shared/mcts.js 默认行为（flag 关逐字节等价），v1/v2 强度当前不变；v3 走 Python 不受影响。
- 每条改动可回滚（单 flag 分支）；未顺手重构。
- 三引擎独立：flag 关零影响；flag 开时 v1/v2 同时受影响（A/B 只测 v1，v2 标注「未单独验证」）。
- 未 commit、未碰生产端口、未改生产配置；集群验证只用测试任务。

## 七、背景

- C2 诊断 `reports/mcts-sharing-diagnosis-1216.md`：本轮明确不动 shared 默认行为；两个 P1 带 flag 独立 A/B。
- C1 先例 `GD_ENDGAME_SUIT_KEY`：默认关 + 逐字节等价，pairing=none（正确性修复非棋力 A/B）；本轮是棋力相关改动，用 mirror-seed + probe=true。
