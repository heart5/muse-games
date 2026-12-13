# C 阶段受控实验接线报告：风格进 rollout（2026-12-13）

- 性质：C 阶段开工第一步 —— 治理拍板 + 受控接线；**A/B 尚未跑**，本报告只交付"可实验的干净开关"，不下棋力结论。
- 上级：`reports/mcts-roadmap-abcd-1213.md`（C 阶段定义）、`docs/guandan-l0-governance.md` §七（rollout 中立性）、§11（开关准入）。
- 范围：一次一处；默认逐字节等价；不碰引擎主逻辑；不重启生产。

---

## 0. 一句话结论

**总控拍板方案二（受控实验放宽），已接通 `GD_STYLE_ROLLOUT` 闸门：默认关、逐字节等价、逐决策动态读取；aggressive 空占位不参与，A/B 待集群。**

---

## 1. 治理决策（总控 2026-12-13 拍板）

三方案里选 **方案二：仅受控实验放宽**。实验边界两条：

1. **aggressive 空占位不参与本轮 A/B** —— `STYLE_PRESETS.aggressive = {}`（无数据支撑、禁猜值），拿它当"带风格"只会得到空覆盖集却偏移世界模型；本轮只在 conservative（`{bombFloor:0.8, noise:0.16}`，真人 362 条配对样本校准）上验证。
2. **新增 env 闸门并登记账本** —— `GD_STYLE_ROLLOUT` 走 §11 准入三条，status=active 待集群结论。

治理 §七的中立性决策**未在生产线放宽**：默认 `tier2` 中立 rollout 保持；只在受控 A/B 里验证"放宽假设"，符合 §七"重新考虑触发条件须单独 A/B 验证"的规定。

---

## 2. 开关登记（§11.1 四项）

| 项 | 值 |
|---|---|
| 开关全名 | `GD_STYLE_ROLLOUT` |
| 默认值 | `'0'`（未设即中立 rollout，逐字节等价） |
| 归属模块 | `engines/v1/decision.js`、`engines/v2/base.js` 读；`engines/shared/mcts.js` 的 `greedyMove` 消费 `opts.rolloutStyle` |
| 实验目的 | 验证 C 阶段假设：rollout 模拟策略也吃风格后，棋力是否提升 |

准入三条自检：

- **(a) 报告登记**：本文件即登记。
- **(b) 默认零变化**：改前/改后决策轨迹哈希完全一致 `9ed4578b2271bc44ece46a678b398cd164ab37108e1f84a6460a2c8870104ea3`（10 seed × 6 档位组，逐决策记录 seat/action/cards）；确定性自检 12/12 逐字节一致；契约 14/14、L0 16/16。
- **(c) 逐决策动态读取**：`decide` / `decideWithMCTS` 内每次读 `process.env.GD_STYLE_ROLLOUT`，无模块级 const 缓存。

---

## 3. 技术接线（最小改动，3 文件）

链路（A3 已留 `opts.rolloutPolicy` 插槽，本轮复用同构的 `opts.rolloutStyle`）：

```
引擎 decide(game,seat,tier,styleKnobs)
  → env=1 且 styleKnobs 非空 → opts.rolloutStyle = styleKnobs
  → mctsRank / evalPass → rollout(..., opts.rolloutStyle)
  → greedyMove(g,seat,policy,rolloutPolicy,shouldYield,rolloutStyle)
  → tier2/3 分支 policy.decide(g,seat,tier,rolloutStyle)  【第4参注入】
  → 引擎层零主逻辑改动
```

改动点：

1. `shared/mcts.js`：`greedyMove` 加第 6 参 `rolloutStyle`（默认 null），tier2/3 分支据此决定是否传第 4 参给 `policy.decide`；`rollout` 加第 7 参并透传；`mctsRank:525`、`evalPass:676` 两处调用传 `opts.rolloutStyle`。
2. `v1/decision.js:180` 后：opts 构造后按闸门写 `opts.rolloutStyle`。
3. `v2/base.js:203` 前：`decideMCTS` 前按闸门写 `opts.rolloutStyle`。

**默认路径**：env 未设 → 不写 `opts.rolloutStyle` → `greedyMove` 第 6 参 null → 第 4 参不传 → 与改前逐字节等价。

**备份**：改前 `.bak-cstage-20261213-221925/`、改后 `.bak-cstage-MODIFIED/`（各 3 文件）。

---

## 4. 验证证据

| 门禁 | 结果 |
|---|---|
| 契约 | 14/14 |
| L0 模块 | 16/16（identify 67/67） |
| 确定性 | 12/12 组同 seed 两次逐字节一致 |
| 默认逐字节等价 | 轨迹哈希改前=改后=`9ed4578b...` |
| 接线单测 `/tmp/verify-cstage.mjs` | PASS（默认第4参 undefined；受控 tier2/tier3 均注入 `{noise:0.16}`） |
| 闸门活性 `/tmp/probe-cstyle-ab.mjs` | **DIFF_CONFIRMED**：conservative 下 env=0 轨迹 `ab24ca64...` ≠ env=1 轨迹 `6d3195e4...`（6 seed × tier5 整局），证明 A/B 两臂确实不同、非空开关 |
| 账本 JSON 解析 | 34 条，flag 唯一 |
| 账本门禁 `check_experiments.mjs` | **通过**：34 条自洽、flag 唯一、retired 无生产分支 |
| `check_style_axes` | 默认参数 proot 跑超 30 分钟、`--games 1` 仍超 10 分钟未完（tier5 MCTS 单步固有开销，非改动引入）；已 kill，改用针对性断言 `/tmp/style-chain-assert.mjs` **6/6 PASS**（balanced 恒等、conservative 值、aggressive 空、KB 子集、新对象、第5参真传）。此项列为待办：换集群/真机补跑完整 29/29。 |

---

## 5. 待办（下一会话接）

1. ~~复跑 `node tools/check_experiments.mjs`~~ 已通过（账本全绿）。
2. 换集群/真机补跑完整 `check_style_axes` 29/29（proot 跑不完；针对性断言 6/6 已过，默认等价已由轨迹哈希严格证明，补齐仅为门禁完整性）。
3. **集群 A/B（本实验的真正目的）**：conservative vs 空对照，≥400 对镜像 + 空对照 + 归属自检，跑前锁定判定标准（§治理 ≥53% 且 CI 下界>50% 正向 / ≤47% 且 CI 上界<50% 负向）。env：`GD_STYLE_ROLLOUT=1` + style=conservative。闸门活性已证（DIFF_CONFIRMED），两臂确实不同。
4. 按结论回写 `conclusion`/`status`：正向再议是否放宽治理；中性/负向按 §11.2 退役规则处理。
5. ~~双端同 hash 提交~~ 已完成（见 §6）；部署生效另案（**本轮不重启生产**）。

---

## 6. 双端同 hash 提交记录（2026-12-13 22:55 CST）

按 `docs/L1-HANDOFF.md` §3 的 `commit-tree` 成对提交流程，两端同 hash：

| 项 | 值 |
|---|---|
| 功能提交 HEAD（两端一致） | `82c8e330de67fa0f38e097d7316b2d58abef5657` |
| TREE（两端一致） | `5c99c2f2f31a4be70759dacc10ba405ca000f83d` |
| BASE（改前 HEAD） | `1e87ea372f44be56ee92040ed14df5a58cbddafe` |
| 提交说明 | C阶段受控接线：GD_STYLE_ROLLOUT 默认关逐字节等价+账本+报告 |
| 作者/日期 | L0-canonical / 2026-12-13T22:55:00+08:00 |
| 核对 | 两端 HEAD/TREE 逐字节一致、工作树 0 changes；远端 `GD_STYLE_ROLLOUT` 未设（中立 rollout，行为零变化） |

说明：本段记录的是功能提交 `82c8e330`。补记本段本身产生的"文档更新提交"不再回写本报告，避免提交 hash 无限递归。未重启生产（守 A/B 离线红线）。

---

CSTYLE_WIRED_PENDING_AB

---

## 7. C 阶段集群 A/B 开跑记录（2026-12-13 23:31 CST）

### 工具缺口修复（开跑前）
预检发现 `experiment_worker → ab_core.runMirrored` 只按座位切 env、不注入 styleKnobs，
而 C 闸门仅在 `decide(..., styleKnobs)` 非空时生效 → 原样跑会得到两臂相同的假 50%。
已修（改动 4 文件，备份 `.bak-cab-20261213-231056/`）：
- `tools/ab_core.mjs`：`runMirrored` 新增 `styleTeamFromArm`/`styleLog`（默认 null→零行为变化）。
- `tools/experiment_worker.mjs`：按 spec.style 注入 styleTeam；**两臂候选种子风格恒定为 conservative**，
  唯一差异是 `GD_STYLE_ROLLOUT` env（ON 臂额外注入 rollout），与 `/tmp/probe-cstyle-ab.mjs` 口径一致；
  归属自检增加「风格探针」（两臂两座位均须拿到 conservative 覆盖集）。
- `dsh.experiments.json`：style-rollout 的 `engine` 由 `v1+v2` 修为 `v1,v2`（集群引擎门禁用逗号分隔，
  原 `+` 会被拒），新增 `style`/`styleOff`/`decisionRule`（预注册判定）；账本 gate 34 条自洽。
- `dsh.cluster.json`：重生成（新增 GD_STYLE_ROLLOUT 透传 + style-rollout active 条目）。

### 本机门禁（全绿）
默认轨迹哈希 `2e8deb7e64ee6aa0` 改前=改后（逐字节等价）；账本 gate 通过；
归属自检 tier2 12 对 / tier4 6 对均 ✅（互补和 100%、env 探针随座位翻转、风格探针恒注入 ✅）；
空对照 tier2 N=60 = 51.7%（band ±8）✅；风格注入轨迹 DIFF 实测 tier2 3/4、tier4 4/4 不同（闸门活）。

### 集群 A/B 参数
- 命令：`DSH_CLUSTER_LAN=0 node /root/workspace/dsh-cluster/bin/cluster.mjs --root <muse-games> --task experiment --spec style-rollout --engine v1 --games 400 --tier 4 --no-selfcheck --shard-timeout 7200000`
- 规模：400 对镜像（800 局），7 节点在线，代码 hash `5702ecd09c29`。
- 预注册判据：ON(styled-rollout) 胜率 ≥53% 且 CI 下界>50% ⇒ 正向再议放宽治理；≤47% 且 CI 上界<50% ⇒ 负向按 §11.2 退役；否则 inconclusive 保持默认中立 rollout。
- 日志：`/tmp/style-rollout-ab-1213.log`、`/tmp/style-rollout-ab-1213.jsonl`
- 状态：**DONE** — 集群已跑满，结论见下。

### 集群 A/B 最终结果（2026-12-13 23:42 CST）

| 项 | 值 |
|---|---|
| 规模 | 50 shards × 8 对 = **400/400 对（800 局）**，err=0，7 节点全在线 |
| 耗时 | 658.9s（约 11 分钟） |
| 开启方(styled-rollout) 胜率 | **49.4%（395:405）** |
| 95%CI | **[45.9%, 52.8%]**（跨 50%） |
| 代码 hash | `5702ecd09c29` |

**判定：INCONCLUSIVE / 中性。** 预注册阈值（≥53% 且 CI 下界>50% 正向 / ≤47% 且 CI 上界<50% 负向）均未达成，CI 跨 50%；按 §11.2「中性 = 落在基线 ±3.5 带内」，49.4% 属中性带。**结论：rollout 吃风格未证出棋力收益，保持默认中立 rollout（GD_STYLE_ROLLOUT 默认关），不放宽治理 §七中立性红线。**

### §11.2 退役（2026-12-14 完成，用户确认）
中性结论触发退役，三清理已执行：
1. **代码**：删 `v1/decision.js`、`v2/base.js` 的 `GD_STYLE_ROLLOUT` env 分支与 `shared/mcts.js` 的 `rolloutStyle` 第 6 参链路（reverse patch `82c8e33`）；三文件经 `cmp` 验证与改前基线 `1e87ea3` **逐字节一致**。
2. **账本/配置**：`dsh.experiments.json` 的 style-rollout 标 `status=retired` + evidence；重生成 `dsh.cluster.json`，flag 移出所有 task 的 env 透传、条目移入 retired 清单。
3. **契约**：三引擎文件均为 P-3、不在 `L0_CONTRACT.json` 的 14 项保护清单内 → 无需改契约 hash；`check_experiments`/`check_contract` 14/14/`check_l0_modules` 16/16 全绿。
4. **工具层**：C A/B 临时注入（ab_core/experiment_worker 的 styleTeam）未进生产代码，备份 `.bak-cab-20261213-231056/`。
- 生产未重启；默认引擎行为与 C 阶段前逐字节相同（引擎代码即改前基线）。
- 状态：**C 阶段关闭（INCONCLUSIVE → 退役）**。路线图下一步 D 阶段另开会话。
