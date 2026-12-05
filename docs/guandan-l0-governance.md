# L0 治理定调：冻结级别重分类与铁律现代化（2026-12-05）

> 总控确认：完全重构语境下，正式下调「绝对冻结」级别。
> 本文件是 L0.1 及后续会话的唯一权威口径，替代散落在旧简报里的「继承不变」表述。
> R4 重构后，所有旧简报已移入 `docs/archive/`；文中对「治理简报 §31」等的引用仅作考古索引。

## 一、定调结论（一句话）

**废止「绝对冻结」，改为「受保护模块 + 声明制」：任何文件都可改，但受保护文件改动必须事前声明、附证据、留回退；铁律按价值重分类，实验方法与生产安全类继续有效，基线必须当前版本重测。**

## 二、冻结级别矩阵

| 级别 | 文件 | 含义 | 改动流程 |
|---|---|---|---|
| P-1 受保护核心 | `games/guandan/ai_mcts.js`（v1 搜索核心） | 不再"绝不可改"；是回归价值最高的参考实现 | 事前声明 → 备份 → 同口径 A/B（≥400 局/配对镜像/空对照/归属自检）→ 双端门禁 → 更新 L0_CONTRACT |
| P-1 受保护核心 | `games/guandan/ai.js`、`belief.js`、`endgame.js`（v1/v2 共用底座） | 改动对双引擎同时可见 | 事前声明"已读，将改" → 评估 v1/v2 双向影响 → 同口径验证 → 更新契约 |
| P-2 共享服务 | `evaluation.js`、`rules.js`、`identify.js`、`actions.js`、`replay.js`、`capabilities.js`、`game.js`、`engines/index.js`、`engines/v1.js`、`engines/v2*`、`featB35.js`、`tools/bc_runtime.mjs` | L0 唯一出口，全局转调 | 数值口径逐字等价验证 + identify 58/58；任何量纲变更须全局审计 |
| P-3 普通 | 其余游戏/工具文件 | 常规开发 | 常规 code review + 门禁 |
| 已删除 | `engines/v3net.js`、`tools/arena.mjs`、`tools/tier_arena.mjs`、`tools/legacy/ai_legacy.js` | R2/R3 重构移除 | 仅存于 tag `legacy/pre-genesis`；禁止复活 |

> 契约现覆盖 **19 个文件**（`node tools/check_contract.mjs` 双端须 19/19）。新增 L0 模块请同步纳入契约。

**旧表述作废**：`ai_mcts.js 冻结，绝不可改`、`ai.js/belief.js/endgame.js 本轮不改`——这些是特定阶段的施工约束，不是永久架构定律。L0-finish 报告中的表述仅描述当期施工范围，不代表后续禁令。

## 三、铁律重分类（保留 / 升级 / 废止）

| 编号 | 旧表述 | 处置 | 新口径 |
|---|---|---|---|
| 1 | 不改 ai_mcts；共享文件改前声明 | **升级** | 受保护模块声明制（见上矩阵）；"不改"改为"声明+证据+回退" |
| 2 | ≥400 局；120±10、240±5 | **保留** | 统计纪律不变 |
| 3 | 同档碰撞隔离单变量 | **保留** | 实验方法不变 |
| 4 | 没有行为数据不写规则 | **保留** | 不变 |
| 5 | E2E 只打隔离实例，不碰生产域名 | **保留** | 与部署流程合并 |
| 6 | 重启生产前查未完成对局 | **保留** | 不变 |
| 7 | 空对照 ~50% 先行 | **保留** | 不变 |
| 8 | 实战 arena 胜率唯一最终判据 | **保留** | 不变 |
| 9 | 配对镜像归属自检 A@B/B@A 互补 | **保留** | L0 已把判据固化进 eval_core/baseline |
| 10 | 强度不侵入决策（三轴解耦） | **保留** | L1 前置约束，L0 先把能力定义成数据 |
| 11 | 胜率门禁必须在当前版本重测 | **升级** | 基线 Artifact 化：baseline.json 固化口径+hash+权威值，baseline.mjs 断言，漂移即失败 |

**新增铁律 12（本期）**：L0 共享服务的数值口径唯一出口是 evaluation.js；任何脚本/工具/引擎不得内联牌力数值字面量（legacy 归档除外）。
**新增铁律 13（本期）**：受保护模块的改动必须同步更新 L0_CONTRACT.json 的 hash，否则契约检查失败。

## 四、契约机制（把铁律变成机器门禁）

- `games/guandan/L0_CONTRACT.json`：登记受保护模块 + 共享服务的当前 SHA-256、级别、允许变更条件。
- `tools/check_contract.mjs`：`node tools/check_contract.mjs [--json]`；比对当前文件 hash 与契约，不一致返回非 0 并列出差异。开发库与生产库均须通过。
- 基线卡 `data/baseline.json`（不入库生产 data/，仅开发库 docs/ 或专用目录）：固化 tier3/5、games、seed 公式、mctsBudget=1e9、权威胜率 45.7%±5、代码 hash、测量日期；baseline.mjs 读取并断言。
- 回退路径：任何受保护文件改动失败，用 `git checkout HEAD~1 -- <file>` 或部署前 tar 备份恢复；生产库用 `git reset --hard <前一次 HEAD>`。

## 五、边界

- 本定调不授权任何 L1/L2 实现；只调整治理口径与 L0 自身的基础设施。
- 历史报告（L0a/L0b/L0finish）里的"不改/冻结"措辞按其当期施工范围理解，不作废其事实记录。

## 六、R0–R5 重构结果（2026-12-05）

| 期 | 内容 | 结果 |
|---|---|---|
| R0 | 双端 git 同源 | genesis `397c10b`；旧历史在 tag `legacy/pre-genesis` |
| R1 | 铁律 12 全覆盖 | `ai_mcts.cardPower` + 5 个 B 线脚本转调 evaluation；224 例零差异 |
| R2 | 去历史包袱 | 删 v3net / arena legacy / ai_legacy / 74 个 bak / 废弃模型 / 运行时 PID |
| R3 | 收敛跑分入口 | 权威入口 = `cluster.mjs` + `baseline.mjs`；删 arena/tier_arena |
| R4 | 文档瘦身 | 8 份旧简报入 `docs/archive/`；当前权威 4 份 |
| R5 | 全门禁 | identify 58/58、契约 19/19、模块自检 16/16、基线 44.2%(dev)/47.5%(prod) |

**日常三条命令**：
```bash
node tools/check_contract.mjs        # 契约 19/19
node tools/check_l0_modules.mjs      # L0 模块自检 16/16（含 identify 58/58）
node tools/baseline.mjs --games 120  # 确定性基线 + 权威值断言
```

## 七、rollout 中立性决策（2026-12-06，L1-2a 定档）

**决策：MCTS rollout 的模拟策略（`ai_mcts.js` 的 `greedyMove`）不消费风格旋钮，固定 tier2/3。**

理由：
- rollout 模拟的是**四家出牌**（含对手），是世界模拟器，不是"我"的决策。
- 让风格污染 rollout = 假设对手也跟我一样激进/保守，这是**对手模型假设**，不是风格。
- 保持中立 = 模拟器只回答"这个局面下大概会发生什么"，风格只作用于"我"的候选评估。
- 后果可控：风格影响候选启发式（`heuristicDecide(game, seat, 3, styleKnobs)`），
  已由 L1-2 接通；rollout 中立性是刻意设计，不是遗漏。

**何时应重新考虑（触发条件，任一满足则单独 A/B 验证）**：
1. L1-4 校准出的 aggressive/conservative 与 balanced 差异过大（如胜率差 >10 点）；
2. 对局回放显示风格在与"对手也同风格"假设下明显更优；
3. 引入真人对手数据后发现 rollout 中立性导致风格失效。

验证要求：若改，必须 ≥400 局配对镜像 + 空对照 + 归属自检，并与当前基线对照。
