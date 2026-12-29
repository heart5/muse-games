# C4 · `GD_V3_TRIBUTE_REUSE` 还贡接入共享策略 A/B 计划（2026-12-29）

## 1. 背景与范围

`reports/optimization-roadmap-20261228.md` V3-4 指出：v3 的 `decideTribute()` 恒返回 `null`，`decide()` 的 `TRIBUTE` 分支调 `aiTributeCard`（进贡最大牌、还贡**最小合规牌**）；而 v2 经 `decideTributeFor(game, seat, true)` → `chooseTributeAction` → `chooseReturn`（三原则/双模式：同队投桃报李、对手拆桥断后）选还贡牌。还贡是 v3 明确弱于 v2 的能力点，也违反「共享底座」总纲的可复用性。

C4 实现（默认关，新 flag `GD_V3_TRIBUTE_REUSE`，`readTiming=per-decision`）：

- `GD_V3_TRIBUTE_REUSE=1` 时，`games/guandan/engines/v3.js` 的 `decideTribute(game, seat)` 与 `decide()` 的 `TRIBUTE` 分支均先调 `decideTributeFor(game, seat, true)`；有策略选牌则采用，无解仍回退 `aiTributeCard`。
- **范围严格限定为还贡**（`tributeTask.kind === 'return'`）：`decideTributeFor` 对 `kind === 'tribute'` 恒返回 `null`，故进贡强制最大牌语义与默认路径逐字节一致；进贡仍是 `aiTributeCard`，不涉及 RL、不改规则校验 `validateTribute`。
- 默认（未设 env 或 `'0'`）时两条贡还路径逐字节等价旧路径；纯 JS、零时钟、无内联牌力字面量（策略复用 `capabilities/tribute_strategy.js`）。

## 2. 治理登记

| 项 | 值 |
|---|---|
| 账本 key / flag | `v3-tribute-reuse` / `GD_V3_TRIBUTE_REUSE` |
| 默认 / 开启值 | `"0"` / `"1"` |
| status / category / pairing | `active` / `active-research` / `mirror-seed` |
| tier / metric / selfcheck | `5` / `win-rate` / `minPairs: 400, probe: true` |
| readTiming | `per-decision`（`decideTribute()` 与 `decide()` TRIBUTE 分支每次实时读 `process.env`；`arena_core.mjs` 贡还阶段 `setFlag(seat)`） |
| 权威清单 | `tools/check_experiments.mjs` 42 → 43 flag |
| 治理文档 | `docs/guandan-l0-governance.md` 42 → 43 flag、47 → 48 账本条目 |
| 集群透传 | `dsh.cluster.json` 全部 6 处含 `GD_V3_L0_POST` 的任务；源头 `/root/workspace/dsh-cluster/config/tasks.json` 4 处同步 |

## 3. 已完成的门禁前证据（本地单测）

- `node --test games/guandan/v3.test.js`：32/32 通过（新增 C4 三条：OFF/未设逐字节等价、ON 还贡与 v2 共享策略一致且 `submitTribute` 合法、三次子进程确定性）。
- 纯规则驱动探针（300 局固定种子进贡/还贡状态机）：286 次还贡策略调用，286 次与 `aiTributeCard` 最小合规牌不同，`submitTribute` 违规 0 次。
- `node tools/check_experiments.mjs` 退出码 0（账本 48 条、权威清单 43 flag、cluster env 一致）；`node tools/check_determinism.mjs` 12/12；`npm test` 337/337；本轮不跑 400 对正式 A/B。
- 小样本还贡切片烟测（100 固定种子 `createGame` + `submitTribute` 状态机，离线零网络、不碰生产 7101）：
  - `GD_V3_TRIBUTE_REUSE=0`：92 次进贡 + 92 次还贡，策略选牌 0 次，v2 一致 0 次，违规 0 次；
  - `GD_V3_TRIBUTE_REUSE=1`：92 次进贡 + 92 次还贡，策略选牌 92 次，v2 一致 92 次，违规 0 次；
  - 进贡在 OFF/ON 下均强制最大牌，与旧路径逐字节一致。

## 4. 固定种子镜像 A/B 计划（供主控执行）

> **历史坑**：旧计划用 `v3ab` + `--no-selfcheck` + `readTiming=module-load`，而实际集群 `v3ab` 任务 argTemplate 恒带 `--control none`、不传 `AB_FLAG`/`AB_ON`，且 `ab_collide.mjs` 曾硬覆写 `readTiming='per-decision'` 绕过 H6 防线；结果 `GD_V3_TRIBUTE_REUSE` 进程启动后定格为常量，两臂同配置，399:401 的 49.9%「中性」结论**评估无效**（见 `reports/c4-tribute-ab-20261229.md`）。本轮改为 `ab` 任务 + `ab_collide` 同档碰撞链路（`per-decision` + `selfcheck` + `v3@v3`），由 `arena_core` 按座位 `setFlag(seat)` 真实切换 `GD_V3_TRIBUTE_REUSE`。

前置：HCX `149.30.242.156:7101` 决策服务健康、A2 门禁合格节点 ≥3、HCX ufw 保持不变。

### 4.1 先做 20~40 对动作差分（非死开关实证，再估样本量）

```bash
node tools/ab_collide.mjs --flag GD_V3_TRIBUTE_REUSE --on 1 \
  --engine v3@v3 --tier 5 --games 20 --selfcheck
```

逐动作历史差分 OFF=0 vs ON=1，确认还贡节点确有选牌差异、`submitTribute` 违规 0、归属自检通过；再据观测差异率与效应量估算正式样本量（不直接上 400 对）。

### 4.2 正式 A/B（`ab` 任务，开启 selfcheck 与 env 透传）

```bash
DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=149.30.242.156 \
  GD_V3_TRIBUTE_REUSE=1 GD_V3_L0_POST=1 \
  node /root/workspace/dsh-cluster/bin/cluster.mjs \
  --root /root/workspace/MUSE/guandan/muse-games \
  --task ab --games <N> --tier 5 --engine v3@v3 \
  --flag GD_V3_TRIBUTE_REUSE --on 1 --chunk 8 --shard-timeout 1800000
```

门禁与判据（治理 §11、铁律 7/9/11/15）：

1. **前置自洽**：`node tools/check_experiments.mjs` 退出码 0（43 flag、48 条、cluster env 一致）；记录本地 bundleHash 与 HCX `/data/work/muse-games` 差异，不改生产代码、不重启服务。
2. **归属自检必开**：`ab_worker` 门禁链 `ab_collide --selfcheck` 通过（ON 恒偶 / ON 恒奇互补 + `flagLog` 探针），禁止 `--no-selfcheck`；H6 防线（`ab_core.assertPairingAllowed`）不得被覆写。
3. **空对照先行**：`v3@v3` 空对照（两侧同 OFF）→ ~50%、镜像两局逐字节一致、err=0。
4. **非死 flag（还贡差分）**：§4.1 20~40 对 OFF=0 vs ON=1 逐动作历史差分，预期多数对局在还贡节点出现选牌差异（策略与最小合规牌在 286/286 还贡局面不同），确认非死开关且无规则违规。
5. **正式强度**：按 §4.1 功效估算的样本量 N 跑 `v3@v3`（`GD_V3_TRIBUTE_REUSE=1` vs `0`），A 胜率与 Wilson CI95；胜率 ≥53% 且 CI95 下界 >50% 才建议采纳并改默认开；中性/负向则保持默认关（不清理分支，留负收益证据）。
6. **完整性 / 确定性 / 回退分层**：`games==expectedGames`、`errs==0`、种子全覆盖、`node tools/check_determinism.mjs` 12/12；`v3Fallback` 中 transport/fuse 占比极低，排除伪对照。

> 注：还贡每局仅 1~2 次且仅影响后续牌型结构，预期收益幅度小于 C1；若落入中性区间，按治理保持默认关并记录结论，不强行采纳。
