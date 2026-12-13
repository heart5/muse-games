# MCTS 基座挖掘 ABCD 路线图 · 总览与阶段核查（2026-12-13）

- 性质：跨会话总览 + B 阶段收尾核查 + C 阶段进入准备
- 权威定义来源：会话 `session-6b2bbf17-473a-44be-ad8b-94bc333494cd` 的 seq 16320（用户定目标）→ seq 16371（助手当场给出四阶段方案）。**全仓 md 中无此路线图定义**；命中的「阶段 A/B/C/D」均为他物（v2 决策四阶段、旧 archive 对抗阶段、solveEndgame2 历史实验）。`docs/system-changelog.md` 的 12-12 条目是事后追记，不是权威源。
- 上级目标（用户原话）：把基座 MCTS 挖掘到极致；基座 / 风格 / 能力 / AI 引擎四维相互配合、不交叉、降耦合、模块化。
- 架构依据：`reports/architecture-retro-1211.md:100-110`——四个可替换插座 + 四条组合规则（依赖单向、能力声明化、三轴正交、数值唯一出口）。注意：架构的「四维解耦」与本文的「A/B/C/D 四阶段」是两套编号，不要混。

---

## 一、四阶段总纲

四阶段按维度递进，顺序 A→B→C→D 不可乱：

```mermaid
flowchart LR
  A["A 能力层解耦<br/>把 MCTS 变成纯搜索积木"] --> B["B 旋钮 A/B<br/>集群量化每个旋钮"]
  B --> C["C 风格层正交<br/>风格注入 rollout"]
  C --> D["D 新增积木<br/>信念阈值 / 候选排序 / 硬规则"]
```

五条红线（seq 16371 原文）：

1. **一次一个**：A→B→C→D，不并行改，每阶段过门禁才进下一阶段。
2. **默认等价**：A 阶段所有改动在默认参数下逐字节等价，否则回退。
3. **不碰引擎**：v1/v2 只在 A 阶段各加传参行，之后不再动。
4. **不重启生产**：A/B 全是离线实验；任何上线另行确认。
5. **工具自检**：每次开跑前必须做 `A@B` 与 `B@A` 胜率互补校验（BC 的 5.8% 教训）——后来自检的 mirror-seed + probe 机制即源于此。

---

## 二、A 阶段：能力层解耦（已完成，2026-12-12）

**问题**：`engines/shared/mcts.js` 有三处越界——顶层 import `decision_base` 的 CFG + `shouldYieldToPartner`（能力层反向依赖引擎配置）、已判死的 value model 死路径、`ROLLOUT_POLICY='tier2'` 写死且 rollout 绕开风格。

**做法**（一次一处、默认逐字节等价）：
- A1 让权规则改 `opts.policy.shouldYield` 由引擎注入；删 `seedCfgFor`。
- A2 删 value model import / 权重常量 / rollout 融合分支（模型已 disabled，全仓无外部消费者）。
- A3 `ROLLOUT_POLICY` 改 `opts.rolloutPolicy`，默认仍 tier2。

**验证**：确定性门禁改前/改后输出逐字节一致（12/12）；`npm test` 89/89、契约 14/14、L0 16/16、账本自洽、平台 79/79。改动仅 3 个文件（mcts.js / v1 decision.js / v2 base.js）。

**成果**：MCTS 变成纯搜索积木——只消费 opts，不反向依赖任何引擎。后续所有旋钮都能在能力层独立 A/B。

**A 方案（不是 A 阶段）**：B-3 结果采纳动作，共享默认 `maxSteps` 80→40（`mcts.js:485/:651`）+ v1/v2 专属旋钮。v1 反测 800 局 ON(旧80) 45.5%（p=0.0121），反推 40 胜率 54.5%；与 v2 B-3 的 56.8% 同向，两引擎交叉印证。commit `8c3aded` → `43ec440`。

---

## 三、B 阶段：旋钮 A/B（2026-12-13 核查：**已收尾**）

原定四组旋钮（seq 16371）：topK 3/5/7、maxSteps 40/80、timeBudget 2000 vs 5000、worlds 12 vs 25。

> **核查结论**：四组中三组有集群数据（maxSteps 正向 / topK 3 负向 / topK 7 不显著 / worlds 不显著），timeBudget 是墙钟诊断开关、按权威理由有意不做棋力 A/B。原方案 topK 要 3/5/7 三档，现 3 与 7 均已实测：**5→3 负向（46.3%）**、**5→7 inconclusive（49.5%，CI[46.04,52.96]）**，合看默认 5 最稳，B 阶段旋钮 A/B 全部收口。四个实验条目 status 全为 `active`（flag 仍在源码、生产 worlds.conf 正用 WORLDS=12，**保持 active 是正确语义**，非缺陷）。
>
> **topK=7 补跑（2026-12-13 完成）**：独立 flag `GD_V2_TOPK_UP`（账本 flag 全局唯一，`GD_V2_TOPK` 已被 B-2 占用），报告 `reports/v2-topk-up-1213.md`、账本第 33 条、集群配置均已落地；确定性 12/12、指纹零漂移、本地自检 ✅（互补 100%，探针 133/154）。集群 400 对（800 局，7 节点，9976.1s，err=0）跑满：开启方 49.5%（396:404），CI 跨 50%，p≈0.55 ⇒ inconclusive，不改默认。首轮因手机过热被杀于 136/400 对，`--resume` 续跑补齐；Pixel6Pro LAN 不通，v1.2.1 自动回退跳板别名入池。

统一流程：v2 专属 env 注入（默认不写 key ⇒ 逐字节等价）→ 账本登记 + 权威 flag 清单 → 小样本归属自检（mirror-seed + probe）→ 集群 ≥400 对镜像 A/B → 跑前锁定判定标准（≥53% 且 CI 下界 >50% 正向 / ≤47% 且 CI 上界 <50% 负向）。

| 旋钮 | 实验 | 结果 | 判定 |
|---|---|---|---|
| worlds 25→12 | B-1 | 本机 24 局 45.8%；集群 144 局 47.2%(p=0.56)；192 局 47.4%(p=0.52)；400 对未跑满 | **inconclusive**，不改默认 |
| topK 5→3 | B-2 | 784 局，46.3%，CI[42.84,49.80]，p=0.0418 | **负向**，保持 5 |
| maxSteps 80→40 | B-3 | 784 局，56.8%，CI[53.27,60.19]，p=0.0002 | **正向**，采纳 40（A 方案落地） |
| timeBudget 2000 vs 5000 | — | 未做集群棋力 A/B；只有本地延迟诊断（默认 ~8s→2000 后 ~2.1s） | **按权威理由有意排除**：墙钟诊断开关，机器负载污染可复现性（`reports/v2-worlds-cap-1211.md:63`、`mcts.js:147-153`） |
| topK 5→7 | v2-topk-up（补跑完成） | 800 局，49.5%（396:404），CI[46.04,52.96]，p≈0.55，7 节点 err=0 | **inconclusive**，保持 5；topK 3/5/7 三档已实测，B 收口 |

**方法论教训**（B-2）：中途读数全是噪声——128 局 43.8%(p=.18) → 256 局 48.1%(p=.57) → 384 局 47.4%(p=.33) → 最终 784 局 46.3%(p=.042)。只有跑满预注册样本才作数。

**机理自洽**：砍候选面（topK）变弱——第 4/5 名候选有实质贡献；砍估值尾部（maxSteps）变强——去掉长链 rollout 噪声。一个减搜索广度、一个减搜索深度，方向相反。

---

## 四、C 阶段：风格层正交（已完成→关闭，2026-12-14）

> **收口结论（2026-12-14）**：C 阶段按本节方案接线（`GD_STYLE_ROLLOUT` 受控开关）+ 集群 400 对 A/B，结果 **49.4%（395:405）95%CI[45.9,52.8] 跨 50% → inconclusive/中性**，未证出棋力收益，不放宽治理 §七中立性红线。2026-12-14 按 §11.2 完成三清理退役：引擎代码回退至改前基线 `1e87ea3` 逐字节一致、账本标 retired、flag 移出集群透传。**C 阶段关闭**。详见 `reports/cstyle-styled-rollout-1213.md` §7。下方为历史方案记录（当时未开始）。

**问题**：风格 6 旋钮（`capabilities.js:30`：bombFloor / blockAt / teamplay / thrift / noise / topNext）目前只走到候选种子打分（`mcts.js:594-596`），rollout 固定 tier2 中立世界（`DEFAULT_ROLLOUT_POLICY='tier2'` :252，`greedyMove` :271，`rollout` :446）。

**链路断点**：风格→覆盖集（`resolveStyleKnobs` :96-116）→覆盖 CFG（`effectiveCfg` decision_base.js:44-64）→注入 `opts.styleKnobs`（v1/decision.js:177-180）→候选种子（mcts.js:594-596）。**第 6 环「进入 rollout 策略」断开**：源码注释明写 rollout 刻意不接风格（治理 §七中立性）——这是设计红线，不是遗漏。

**方案**（seq 16371）：风格层把 `STYLE_KNOBS` 经 `opts.styleKnobs` 传给能力层，能力层**只在 rollout 策略里消费**（`opts.rolloutPolicy` 接收 style），引擎层零改动。A3 已留好 `opts.rolloutPolicy` 插槽——全仓仅 mcts.js 内部出现，**无任何调用方设置过**，所以技术接线很小。

**前置障碍**：
1. **治理决策**：rollout 中立性红线要不要放宽？带风格的 rollout 会改变世界模型，可能让搜索偏向自己的风格 → 必须单独 A/B，检验的不只是棋力还有中立性假设。
2. **数据**：aggressive 预设是空占位（禁止猜值），只有 conservative 用真人 362 条配对样本校准了 2 项（bombFloor 0.8、noise 0.16）。要做有意义的 C 阶段 A/B，可能需先补 aggressive 校准数据。
3. topNext 未接 CFG（`STYLE_CFG_KNOBS` 显式排除，check_style_axes F 组锁死），不进本阶段。

---

## 五、D 阶段：新增积木（2026-12-14 全部收口关闭）

> **D 阶段关闭结论（2026-12-14）**：三项可立项积木逐一 A/B 收口——硬规则阈值中性 49.6% 退役、EG2 对抗解负向 38.8% 退役（P-1 本体同删）、信念 ESS 阈值中性 51.4% 退役（P-1 逐字节还原）。价值模型禁止复活；候选排序器本机 13 维 pairwise 无信号、属 ×100 重放大项目，不在本轮范围。D 阶段无正向积木落地，维持既有基线引擎。

| 积木 | 现状 | 缺口 / 做法 |
|---|---|---|
| 信念采样 | 粒子滤波完整（200 粒子 / ESS 0.25，belief.js:20-24）；残局换世界采样（手牌 ≤14）+2.5 点已上线 | ESS 阈值 A/B（0.25 vs 0.5）2026-12-14 复验 **中性 51.4%（411:389，CI[47.9,54.8] 跨 50%）**，按预注册判据退役、默认保持 0.25、代码逐字节还原（P-1 契约哈希 `b8a7baeb` 不变），见 `reports/belief-ess-1214.md` |
| 残局 | 单方最少手数解（`foundation/endgame.js:74-129`，≤8 张且对手 ≤12）；双方对抗解 `GD_V2_EG2` 已于 2026-12-14 复验负向坐实（38.8%）并按用户拍板连 P-1 本体一起删、契约哈希更新至 `ad7e6c53`，见 `reports/eg2-adversarial-recheck-1214.md` | 对抗解方向封死（历史 38.5% + 复验 38.8% 一致）；残局只剩单方解 |
| 候选排序器 | **完全不存在**，全仓只有 `mlbel.js:3` 一句否定注释「不接管候选排序」 | 本机 13 维 pairwise 已证无信号；要救走「×100 重放降方差」大项目，排最后 |
| 硬规则层 | mcts.js:565-583 阈值全硬编码，无 A/B（GD_BOMB_TIMING 已移除，:568-570） | 属能力层内部，可在 B 之后顺手测 |
| 价值评估 | value model 已被 A/B 判死（67.5%→25%），A2 已删净；value_net.js/value_net2.js 无生产 import | 无替代品，不复活 |

---

## 六、注释债修复（2026-12-13）

- 问题：`games/guandan/engines/v2/base.js:194` 注释写「默认未设 → 走共享默认 80」，但共享默认已在 A 方案改为 40（`mcts.js:485/:651`）。
- 修复：改为 40，并补一行说明 A 方案时点 + `GD_V2_MAXSTEPS=80` 可复现改前行为。纯注释，零行为变化。
- 核查：`mcts.js:446` 的 `rollout(g, seat, maxSteps = 80, ...)` 形参默认 80 是**刻意保留**——两个调用点（:511/:662）都显式传 `maxSteps`，形参默认永远不会被用到；不动它。v1/decision.js:181-182 注释已是新的 40，无需改。

---

## 七、相关文件索引

- 权威源头：会话 seq 16320 / 16371（本文件首节）
- 架构依据：`reports/architecture-retro-1211.md`
- A 方案验证：`reports/v1-maxsteps-verify-1213.md`
- B-1：`reports/v2-worlds-cap-1211.md`；B-2：`reports/v2-topk-cap-1212.md`；B-3：`reports/v2-maxsteps-cap-1212.md`
- 时间预算：`reports/mcts-time-budget-1212.md`（生产 drop-in，非棋力 A/B）
- 账本：`dsh.experiments.json`（四个实验条目 + mcts-time-budget）
- 原理讲透：`docs/guanlan-08-mcts.md`
