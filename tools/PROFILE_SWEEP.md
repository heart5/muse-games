# MCTS profile 调参扫描工具（profile_sweep）· 使用与登记说明

> 轻量说明文件，放在 `tools/` 下，**不是** `docs/` 正式文档。工具本体：`tools/profile_sweep.mjs`（2026-12-16 纯新增，不改现有文件、不提交）。

## 1. 用途与边界

方案 A（`reports/mcts-profile-planA-1216.md`）已把 4 处引擎性格上移到各引擎冻结 profile：

- `V1_MCTS_PROFILE`（`games/guandan/engines/v1/decision.js:20`）
- `V2_MCTS_PROFILE`（`games/guandan/engines/v2/base.js:39`）

两份初值相同且从未各自调过；roadmap §六把它们列为「最低垂果实」。本工具为**调参铺路**：对指定 profile 键扫候选值，每个候选与**默认 profile 值（对照组 baseline）**做镜像 A/B，输出 `{key,value,rate,ciLow,ciHigh,verdict}` JSON 行。

**边界（重要）**：

- 不改现有实验逻辑、不改棋力、不改生产行为；只新增 `tools/profile_sweep.mjs` 与本文件。
- 不自己实现 A/B 统计：对局走 `ab_core.runMirrored`（`eval_core` 的 `collideSeed` / `aggregate` 口径），CI 沿用 `tools/ab_seedtier.mjs:146-150` 的 Wald 公式。
- 临时实验 spec **在内存派生**（`ab_core.getExperiment(id, overrides)`），不落盘、不碰 `dsh.experiments.json` 本体。
- 归属自检 / probe **强制开启**（`pairing=mirror-seed` + `readTiming=per-decision`），不可跳过；`--no-selfcheck` 仅供工具链自检，出不了棋力结论。
- **profile 注入钩子已落地（2026-12-16，T3）**：v1/decision.js 的 `resolveV1Profile(env)` / v2/base.js 的 `resolveV2Profile(env)` 在读冻结 profile 前先看 `GD_MCTS_PROFILE_V1/V2` env（值为 JSON 串），有则经 schema 归一化覆盖、无则逐字节等价返回冻结默认。两个 flag 已登记账本（profile-override-v1/v2），cluster 5 处 envPassthrough 已透传，`check_experiments --strict` 通过。**因此 sweep 现为真跑**：env 钩子不生效时必是空对照恒 50%（跑前用 `--probe`/归属自检确认 flag 真实生效，见 §4）。

## 2. CLI 用法

```
node tools/profile_sweep.mjs --engine v1|v2 --key <profile键> \
     --values 100,60,120 --games 400 --tier 3 \
     [--base <baselineLabel>] [--spec <experimentId>] \
     [--cluster] [--out <file>] [--no-selfcheck] [--dry-run]
```

| 参数 | 说明 |
|---|---|
| `--engine v1\|v2` | 目标引擎，决定 flag 名 `GD_MCTS_PROFILE_V1/V2` 与 spec 默认 id |
| `--key` | 支持 `payoff.rankFirst/rankSecond/rankLose/oppFinish/rankStep/handDiffWeight`、`rolloutPolicy`、`blockOppLeftMax`、`topK` |
| `--values` | 逗号分隔候选值；数值键用数字，`rolloutPolicy` 用 `tier2\|tier3\|greedy\|heuristic`；非法值 fail-fast |
| `--games` | 镜像对局数（每对 2 局），默认 400 |
| `--tier` | 单个档位，默认 3；与 `--task ab` 同口径 |
| `--base` | 对照组标签（登记用，默认 `default`）；**对照组恒为默认 profile 值，不随此标签改变** |
| `--spec` | 专用实验 spec id，默认 `profile-sweep-v1/v2`；未登记时工具用内存骨架回退 |
| `--cluster` | 真实大样本走 `/root/workspace/dsh-cluster/bin/cluster.mjs --task ab`；不加则走内建 `ab_core.runMirrored` |
| `--out` | 追加汇总 JSON 行到文件（可选） |
| `--no-selfcheck` | 仅供工具链自检，跳过归属探针；**禁止用于棋力结论** |
| `--dry-run` | 只解析配置 + 打印每个候选将执行的命令/spec，不产生任何对局 |

**dry-run 示例**：

```
node tools/profile_sweep.mjs --engine v1 --key payoff.rankFirst \
  --values 100,60,120 --games 400 --tier 3 --base default --dry-run
```

输出（每候选一段）：

```
# profile sweep: engine=v1 key=payoff.rankFirst base=default(默认={"payoff":{"rankFirst":100}})
# candidates=100,60,120 games=400 tier=3 spec=profile-sweep-v1
# 对照组=默认 profile；candidate 为 ON 臂，默认值为 OFF 臂；mirror-seed + 归属自检/ probe 强制开启
# 临时 spec（不落盘）= {"id":"profile-sweep-v1","flag":"GD_MCTS_PROFILE_V1","pairing":"mirror-seed","readTiming":"per-decision","arms":{"on":"candidate","off":"default"},"selfcheck":...}
DRY-RUN value=100
  profile: {"payoff":{"rankFirst":100}}
  env:     GD_MCTS_PROFILE_V1={"payoff":{"rankFirst":100}}
  cmd:     node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --task ab --games 400 --tier 3 --engine v1 --flag GD_MCTS_PROFILE_V1 --on 1 --spec profile-sweep-v1
  verdict-rule: rate>=0.53 & ciLow>0.50 => positive; rate<=0.47 & ciHigh<0.50 => negative; else inconclusive
```

`--dry-run` 先把 CLI 解析、取值校验、默认对照组、flag/spec 派生与命令生成全部跑一遍，确认无误后再由主控决定是否真跑 400 对。

## 3. 判定门槛与输出

与 `dsh.experiments.json` 既有门槛（`conclusion` / `decisionRule` 多条，如 `:300-301`）逐字一致：

- **正向 positive**：`rate >= 0.53` 且 `ciLow > 0.50`
- **负向 negative**：`rate <= 0.47` 且 `ciHigh < 0.50`
- **否则 inconclusive**（中性，保持默认，不动棋力）

统计口径：`rate = highWin / (highWin + lowWin)`（ON 臂=候选，OFF 臂=默认），95% CI = `rate ± 1.96·√(0.25/N)`，`N = 2 × games`（mirror-seed 每对两局）。与 `ab_seedtier.mjs` / 历史 400 对 A/B 同口径，未引入新的统计方法。

输出：每候选一行 JSON：

```json
{"key":"payoff.rankFirst","value":60,"rate":0.452,"ciLow":0.414,"ciHigh":0.490,"verdict":"negative","games":800,"highWin":362,"lowWin":438,"errs":0}
```

## 4. 登记流程（新旗必须先登记再跑）

profile 调参属**新实验**，`GD_MCTS_PROFILE_V1/V2` 是新旗。按治理要求，**先登记、后跑**，顺序如下（均由主控统一处理，本工具不代改）：

1. **`dsh.experiments.json` 登记**：新增 `profile-sweep-v1` / `profile-sweep-v2` 两条 active 实验，声明 `flag`、`engine`、`pairing=mirror-seed`、`readTiming=per-decision`、`arms`、`selfcheck`（minPairs / complementBand / probe / timeoutMs）、`control=true`（用于空对照 50% 门禁）。
2. **`tools/check_experiments.mjs` 校验**：跑 `node tools/check_experiments.mjs --strict`，确认账本自洽、反向扫描无未登记 flag；有缺口先补齐。
3. **`dsh.cluster.json` 透传**：由生成器把 `GD_MCTS_PROFILE_V1` / `GD_MCTS_PROFILE_V2` 写入 `tasks.ab` / `tasks.experiment` / `tasks.bench` 的 `envPassthrough`，并纳入 `activeFlags`；确认 `bundleFiles` 含所需工具。
4. **注入钩子落地**（主控在引擎/对局层）：按座位读 `GD_MCTS_PROFILE_*` 的值（JSON patch），只覆盖被测键、其余落默认 profile；确保 ON 侧=候选、OFF 侧=默认，探针能记到归属翻转。
5. **先门禁后烧算力**：`node /root/workspace/dsh-cluster/bin/cluster.mjs --root <repo> --probe` 探节点；再跑归属自检（`--selfcheck`，确认探针 ON 恒偶/恒奇均生效、互补和≈1）与空对照 50% 门禁（`--control`）。两项过了才跑 400 对。
6. **跑 400 对**：用本工具 `--cluster` 逐候选执行；每个候选的输出 JSON 行即预注册结论，按 §3 门槛判定。

治理红线：

- **默认逐字节等价（铁律 15）**：默认 profile 值恒为对照组；任何改默认的行为都必须先有正向 A/B 结论 + 主控确认，不能由 sweep 工具自动改。
- **一个旋钮一次实验**：每次只扫一个 `--key`；候选与默认之外不叠加其它 profile 改动。
- **跑满预注册样本再定论**：中途读数全是噪声（历史教训见 `reports/v2-topk-cap-1212.md`）。
- **结论落纸**：sweep 结果写进报告并由主控登记进 `dsh.experiments.json`，negative/inconclusive 按 §11.2 三清理（引擎分支、账本、透传）或保持默认。

## 5. 复用点（对 ab_core / cluster）

- `ab_core.getExperiment(id, overrides)` → 派生临时 spec（内存，不落盘）。
- `ab_core.runMirrored` → 镜像对局与 N1 聚合；`ab_core.emitResult` → 统一末行输出。
- `ab_core.selfcheckFromSpec` / `checkControlRate` 的契约（minPairs / complementBand / probe / 50% 门禁）由 `cluster --task ab` 的门禁链路消费，本工具不另造判据。
- `/root/workspace/dsh-cluster/bin/cluster.mjs --task ab` → 真实大样本跨机跑（自检 / 空对照 / 分片 / 重试 / 聚合全复用既有链路）。
- CI 与 verdict 公式沿用 `ab_seedtier.mjs` 与账本既有门槛，未新写统计方法。

> 本轮未 commit，交主控统一验收后提交。工作区其他文件（含其他代理的改动）保持原样。
