# 掼蛋 AI 工程 · 03 三轴工程档案

> 定位：L1 三轴的**进展档案**。回答「每轴做到哪、关键结论是什么」。
> 带日期与 HEAD，阶段推进时更新。技术细节见 `guandan-l1-archive.md`。
>
> **现状快照（2026-12-16，与 `L1-HANDOFF.md` §7 同源，此处为权威维护点之一）**：
> 当前 HEAD `2de4d10`（v3 阶段2 历史喂入已部署；前端 `?v=1797351406885`）；
> 契约 14/14、L0 模块 16/16、单测 274/274、账本 45 条（权威 40 flag）、端到端 23/23，公网 health ok。
> 三轴现状只在本文件与 `L1-HANDOFF.md` §7 维护，其他文档只写指向不复述。

## 一、智力轴（strength）

**状态：已生效，五档（1–5）。**

- 1–3 档：启发式（CFG 驱动）。
- 4–5 档：IS-MCTS + 信念 + 残局求解。
- 重构期修复（L1-4 前置）：MCTS 候选种子原先硬编码 tier3，导致 4/5 档的 CFG 差异被静默丢弃；
  改为按真实档位取 seedCfg（`f83a7b1`），400 局配对 A/B 中性（tier4 50.0% / tier5 49.6%）。
- 回退开关：`GD_SEED_TIER=3` 复现旧行为，仅供 A/B，生产不设。

## 二、引擎轴（engine）

**状态（2026-12-16，HEAD `2de4d10`）：v1 磐石（可选，原默认）/ v2 谋定（实验，profile 注入已独立）/ v3 潜渊（guandan-rl 学习，阶段2 后对 v1 92.3% / 对 v2 90.5%，`GD_V3_HISTORY` 默认开）。**

> 引擎轴近期落地（均已部署）：性格参数上移到 v1/v2 各自 profile（方案 A，默认逐字节等价，
> 集群 120 对冒烟 45.0% 与基线一致，`reports/mcts-planA-closeout-1216.md`）；
> MCTS 两个 P1 修复（`GD_MCTS_PASS_SAME_WORLD` / `GD_MCTS_FIXED_BUDGET`，默认关，集群 400 对中性未启用）；
> endgame 花色 flag（`GD_ENDGAME_SUIT_KEY`）；**v3 阶段2 `GD_V3_HISTORY` 默认开**（把对局历史喂给 RL，
> 400 对 v3@v1 = 92.3%、400 对 v3@v2 = 90.5%，见 `reports/v3-stage2-ab-result-1216.md` / `reports/v3-stage2-ab-vs-v2-1216.md`）。
> 新增旗已登记账本（45 条 / 权威 40 flag），详见交接卡 §7。

- v1：搜索驱动，成熟稳定（2026-12-16 前为生产默认，现为可选基线）。决策核心 `engines/v1/decision.js`，
  注入自有 policy 复用 `shared/mcts.js`（tier4/5）。
- v2：**彻底独立，零 v1 决策依赖**。决策核心 `engines/v2/base.js`（自有启发式底座，
  业务语义量纲，不读 v1 数值字面量）+ `engines/shared/mcts.js`（tier≥4 默认注入共享搜索）。
  COMPO/ROLE 层默认关（1000 对消融证明 COMPO 负贡献 -8~-9、ROLE 中性），
  `GD_V2_COMPO=1` / `GD_V2_ROLE=1` 可开层消融。原 `engines/v1/compat.js` 临时桥已删。
  强度链：纯底座 vs v1 45.6% → 注入 MCTS 后相对底座 53.4%，合成 vs v1 约 48.6%；速度代价约 4.7×。
  MCTS 全解见 `guanlan-08-mcts.md`。
- v3：**潜渊 Abyss（guandan-rl 学习型，2026-12-15 上线；阶段2 后 92.3%，`GD_V3_HISTORY` 默认开）**。单步出牌走 HTTP 调 HCX 常驻
  决策服务 `gd_decide_server.py:7101`（systemd 用户服务 `gd-decide.service` 托管，崩溃自愈/开机自启）。
  引擎文件 `engines/v3.js`（同步 decide + worker 桥接）+ `engines/v3_worker.js`（HTTP 客户端）；
  环境变量 `GD_DECIDE_PORT`/`GD_DECIDE_URL`/`GD_DECIDE_HOST`；`sanitizeMove` 双校验（identify + canBeat）；
  进贡还贡回退 v2 内置；服务无响应 6s 超时回退 pass。用户可选：前端平铺三选（**2026-12-16 起默认 v3**）+
  平台 `get_engines` 消息 + `sanitizeEngineId` 白名单。详见 `reports/guandan-rl-v3-engine-1215.md`。
  **A/B 结论（2026-12-15 空历史，`reports/v3-ab-final-1215.md`）**：tier5 同档 400 对 v3@v1 = 44.8%
  （179:221，CI[39.9,49.6]，p=0.036），**显著弱于 v1**；空对照 v1@v1 55%（p=0.32 不显著）不改结论。
  根因：`set_view` 每步把 `played`/`history` 清零 → 模型只看到「空历史」（`reports/v3-baseline-reconnect-1215.md`）。
  **阶段2 结论（2026-12-16，`reports/v3-stage2-ab-result-1216.md`）**：把 `game.history` 喂进 RL
  （`GD_V3_HISTORY`，**默认开**，`=0` 显式关闭）后，同口径 400 对 v3@v1 = **92.3%（369:31）**
  CI[89.6,94.9]，err=0；空对照 v1@v1 45.0%、归属镜像 v1@v3 0%（6 局）互补 → 归属正确。
  链路：v3.js payload 追加 `history`/`played`/`lastPlayer`/`passes`/`finished` →
  `gd_decide_server.py` 用 `classify_cards` 反推 (kind,key) → Rust `set_view` 新增 5 可选参数。
  **判定**：采纳，默认开；**2026-12-16 用户拍板 v3 切为默认引擎**（`b941e5d`，老用户选择保持）。
  **对 v2（2026-12-16，`reports/v3-stage2-ab-vs-v2-1216.md`）**：400 对 tier5 v3@v2 = **90.5%（362:38）**
  CI[87.6,93.4]，z=16.20 p≈5e-59，err=0；归属镜像 v2@v3 8 局 12.5% 互补。强度链 **v3 > v2 > v1**。
  另：100 对「让权补丁」A/B = 37% 无正向，已 revert（历史 revert 提交 `42efa8d`）。
  **注意区分**：此处 `v3` 与历史「v3net」（2026-12-07 判死的 BC 引擎，registry 已注销）**不是一回事**，
  v3net 的 registry id 是 `v3net`，勿因编号相近混淆。
- 已删除：v3net（registry 注销，代码存 `legacy/pre-genesis` tag）；
  旧内核 `ai.js`/`ai_mcts.js`/`belief.js`/`endgame.js`/`engines/v1.js`（2435 行）已清，能力上移 foundation/shared。
- **v4（case/反事实推理）已否决**（2026-12-07）：用 382 条生产真人样本验证「同类局面反复犯同类错」，
  全特征口径重复率仅 **5.5%**（门槛 30%），分歧行 8.8%。原因不是样本不足而是**结构性障碍**——
  case 库要求「同 seed 同局面 ≥3 案例」，但每局只有 19 个决策点，扩局数不会增加同局内样本。
  详见 `reports/game-platform-and-delivery.md`。**「第三引擎」的否决仅针对 v4 case/反事实方向，
  不适用于 2026-12-15 上线的 v3 学习型引擎（那是新方向、新前提）。**
- 统一接口：`decideWith(id, game, seat, tier, styleKnobs)` / `decideWithAxes(...,strength,style)`。

## 三、风格轴（style）

**状态：通道全线打通；conservative 已填值并经两批样本复证，aggressive 仍空。**
**topNext 挂起**：第 6 个旋钮未接入 CFG，领出分歧分析（`reports/game-foundation.md`）
证实方向偏保守（66.7%）但样本仅 90 条、且混杂 AI 2 档强度不足，未达裁定门槛 → 维持忽略，等样本。

### 3.1 旋钮体系

`STYLE_KNOBS`（6）：`bombFloor / blockAt / teamplay / thrift / noise / topNext`
`STYLE_CFG_KNOBS`（5）：前 5 个（`topNext` 尚未接入）。
覆盖语义：键不出现 → 沿用 tier CFG；键出现 → 用预设值覆盖。空集 `{}` = 恒等映射。

### 3.2 预设值（2026-12-07）

| 风格 | 值 | 依据 |
|---|---|---|
| balanced | `{}` | 恒等映射，永不改；脏值清洗目标 |
| conservative | `{bombFloor:0.8, noise:0.16}` | 362 条真人配对样本（22 局）校准 |
| aggressive | `{}`（空占位） | 数据不足，拒绝猜值 |

**conservative 证据链**（两批独立真人样本交叉验证，共 744 条）：
- `bombFloor 0.8`：吻合率单调递增（0.1→33.1% … 0.8→43.6%），McNemar 16:1 p<0.05，A/B 强度中性。
  **复证**（382 条，2026-12-07）：0.8→46.6%/+5.5pt，McNemar 1:22 p<0.0001，全部旋钮中最强证据。
- `noise 0.16`：吻合率单调递减（0.6→35.1% … 0→41.7%），McNemar 25:8 p<0.05，A/B 变强（可接受）。
  **复证**（382 条）：0.16→44.5%/+3.4pt，McNemar 2:15 **p=0.0023 显著**。
  （中途 167 条样本时 p=0.18 不显著，补齐后转显著 = 样本量不足的假阴性，非值无效。）
- `blockAt`/`thrift` 无信号、`teamplay` tier2 默认已最优 → 不动。宁少勿多。
- **不改成 noise=0.08 的原因**：0.08（45.8%）虽略高于 0.16（44.5%），但置信区间重叠，
  且泛指"noise 越低 AI 越强"——改 0.08 等于借风格校准增强 AI 强度，违反正交红线。详见 `reports/game-foundation.md`。

### 3.3 风格语义定档（治理 §九，四种情形）

| 场景 | 决策调用 | 受风格影响 |
|---|---|---|
| 真人建议（托管关，默认） | `decideWith` 四参 | 否 |
| 真人建议（托管开） | `decideWithAxes` 带风格 | 是（设计变更） |
| `analyzeFor` 算牌 | `decideWith` 四参 | 否（恒中立） |
| AI 座位自己行棋 | `decideWithAxes` 带座位风格 | 是 |

**两条不变量**：
1. 界面亮着的牌 === 托管打出的牌（`runTurnTimer` 只照 `turnSuggestion` 落子，绝不二次计算）。
   P1-A（2026-12-13）真人建议档位 5→3；P1-C 起建议计算**异步化**：
   `scheduleAITurn` 只置代次 `_turnGen` 并 `setTimeout(0)`，真正算牌在 `publishTurnSuggestion` 内完成，
   20s deadline 从建议**发布时刻**起算；玩家出牌/手动接管会 `++_turnGen` 作废在途建议，防旧建议复活。
2. 默认路径中立：托管开关默认 false，关时全链路不读风格。

**两个默认值刻意不同**：内核 `DEFAULT_STYLE='balanced'`（脏值清洗目标，必须中立）
vs 平台 `DEFAULT_ROOM_STYLE='aggressive'`（房间业务默认）。J3 断言守护，禁止"统一"。

### 3.4 采集链路

prod 7001 开采集（`GD_CAPTURE_STYLE=1`），纯记录（绝不调用决策函数），
离线用隔离子进程扫描（铁律 14）。数据落 `/home/baiyefeng/style-capture.jsonl`，不碰 DB。
采样仅用于离线校准，不得回灌生产决策路径。

## 四、三轴自检

```bash
node tools/check_style_axes.mjs      # 29/29（A 契约/B 接口/C 决策级/D 整局/E 覆盖真生效/新 conservative 验收）
node tools/check_platform_style.mjs  # 79/79（G 接线/G2 托管/H 脏值/I 口径/J 默认值/K 界面出牌一致）
```

## 五、独立复证（2026-12-07）

`reports/game-foundation.md`：用第二批 382 条 v1/tier2 真人样本（`data-samples/` 归档）
交叉验证 conservative 填值，**全部旋钮方向与显著性复证通过，填值不改**。
采集原始 1074 条中含 692 条 v2 样本，按踩坑 10（v1/v2 不可混算）已剔除。

**L1-4 阶段目标达成，L1 主体收官。**

## 六、下一步

- **引擎轴（2026-12-16 更新）**：v2 自有底座+共享 MCTS 已上线；方案 A 后 v1/v2 各有独立 MCTS profile
  （初值相同，默认逐字节等价）。**profile 旋钮线已判边际收益耗尽（2026-12-16 P1.1 收口）**：
  blockOppLeftMax 1/2/5 各 400 对 tier4 全中性（48.5%/48.75%/49.88%，默认 3 保留），
  与 topK 3负/5稳/7中性、worlds 12 中性、maxSteps 40 已采纳拼图一致——
  见 `reports/v1-profile-sweep-1216.md`。剩余提升空间转向 v3 纳管 B 类或更大粒度搜索改动。
  两个 P1 flag 若将来启用，需按各自场景（设正数时间预算 / 关注过牌质量）补 v2 独立 A/B。
  **v3 潜渊阶段2 已收尾**：`GD_V3_HISTORY` 默认开（历史喂入，对 v1 92.3% / 对 v2 90.5%）已部署 `2de4d10`；
  下一步可选：tier3/4 验证、engineDefault 2026-12-16 已切 v3（`b941e5d`），强度链 v3>v2>v1 已补齐。见 `reports/v3-default-engine-1216.md`。
  **v3 纳管 A 类 5/5 收口（2026-12-17）**：A4 桥接契约定性 + 熔断器 `GD_V3_FUSE`（默认开，
  传输层连续 2 失败快速回退 v2 免 6s 雪崩，每 10 次半开探测，纯计数零时钟，正常路径逐字节等价）
  已部署 `ee1ad5e`，见 `reports/v3-a4-bridge-fuse-1217.md`。
  可选优化：缓存 v2 底座的 `estimateHands` 缩小约 4.7× 速度差（未做，待立项）；
  MCTS 性能已到局部最优（见 `reports/mcts-perf-closeout-1215.md`），停止搜刮式小步优化。
- **风格轴**：若要填 aggressive，需真人刻意激进打法的样本，另做采集/A/B（禁止猜值）。
- **风格进 rollout（C 阶段，2026-12-14 关闭）**：受控 A/B（`GD_STYLE_ROLLOUT`）集群 400 对
  49.4%（395:405）CI[45.9,52.8] 跨 50% → 中性/inconclusive，未证收益、不放宽治理 §七；
  开关已按 §11.2 退役（引擎回退至 `1e87ea3` 逐字节一致）。详见 `reports/cstyle-styled-rollout-1213.md` §7。
  rollout 中立性红线**维持**。
