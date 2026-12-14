# v2 MCTS 让权口径切换 A/B 提示词（shouldYield v1口径 → V2口径）

> 本提示词由 lead 会话生成，供新会话执行。
> 这是"两个引擎彻底解耦"的**最后一个语义残留**的收口：v2 的 MCTS 搜索内部让权，
> 仍指向 v1 的让权函数。切换到 v2 自己的实现是**行为变更**，必须单独立项 A/B。

---

## 一、背景（你要做什么、为什么）

### 已完成的事实（上一步，勿重做）

- v2 档位表已解耦：新增 `engines/v2/cfg.js`，v2 改档不再影响 v1（纯重构，零行为变化，已验证）。
- 遗留项：`engines/v2/base.js:188` 注入 MCTS 的 `policy.shouldYield` 仍指向
  **v1 口径** `shouldYieldToPartner`（来自 `shared/decision_base.js`），
  而 v2 自己的 `shouldYieldToPartnerV2` 在 `base.js:58` 已定义、且**已在 `base.js:106`
  的 v2 出牌评分路径使用**——唯独 MCTS 搜索内部没用它。

### 这次要动的（唯一一处）

```js
// engines/v2/base.js:186-189（约），当前：
policy: { decide, decideWithCfg, shouldYield: shouldYieldToPartner },  // ← v1 口径
// 目标：
policy: { decide, decideWithCfg, shouldYield: shouldYieldToPartnerV2 }, // ← v2 口径
```

### 两个让权函数的语义差异（已核实）

| | v1 `shouldYieldToPartner`（当前 MCTS 用） | v2 `shouldYieldToPartnerV2` |
|---|---|---|
| 位置 | `shared/decision_base.js:81-137` | `engines/v2/base.js:58-80` |
| 队友领出时 | `playsBomb` 恒 truthy bug（默认 `GD_FIX_YIELD_BOMB=0`）→ **队友领出一律 pass** | 按真实牌型判断：**只有真炸弹压队友才 pass** |
| 对手临门（≤2张） | 必须拦（P1 例外） | 必须拦（`oppMin<=2` 早退） |
| 队友快走完（≤5张） | 让 | 让 |
| 队友领先且安全 | 让 | 让（`partnerHand <= oppMin`） |

**核心差异只在一处**：v1 版"队友领出时无条件让权"，v2 版"只有用真炸弹压队友时才让权"。

### ⚠️ 必须先读的关键历史（决定本次实验设计）

`fix-yield-bomb` 账本条目（`dsh.experiments.json` → `experiments.fix-yield-bomb`）已有结论：

> 修复 IIFE 缺 `()` 后 tier4 胜率 **46.1%**（369:431，p=0.028）**显著变弱**；
> 保留默认 0 不启用。根因：该"bug"在 MCTS 顶层硬规则里实现了"队友领出永远 pass"的强让权，
> 反而是有益的。

**含义**：v2 的 `shouldYieldToPartnerV2` 语义上等价于"把 `GD_FIX_YIELD_BOMB` 从 0 拨到 1"，
而那个方向在 v1 上已经**显著负向**。因此本次 A/B 有很高概率也是负向/中性——
**这正是为什么必须先做便宜的前置信号，再决定是否上集群**（见 §三）。

---

## 二、事实清单（file:line，动手前可复验）

1. 切换点：`engines/v2/base.js:188`，`policy: { ... shouldYield: shouldYieldToPartner }`。
2. V2 让权函数：`engines/v2/base.js:58` `shouldYieldToPartnerV2`，已在 `base.js:106`
   （v2 出牌评分路径）使用。
3. v1 让权函数：`engines/shared/decision_base.js:81-137`，`playsBomb` 默认 bug 在 `:96-104`。
4. shouldYield 在 MCTS 里的实际消费点（`engines/shared/mcts.js`）：
   - `:285 greedyMove` → 默认 `rolloutPolicy='tier2'` 时走 `policy.decide` **不调 shouldYield**；
   - `:304 cheapMove`（非 tier2/tier3 rolloutPolicy 时）`:318/:372` 调 shouldYield；
   - `:560`（evalPass 阶段）`:561` 调 shouldYield；
   - `:506/:543/:663` 是 shouldYield 从 `opts.policy.shouldYield` 取值的注入点。
   **注意**：v2 当前默认 `rolloutPolicy` 未显式设置 ⇒ 走 `DEFAULT_ROLLOUT_POLICY='tier2'`
   ⇒ greedyMove 大部分路径不调 shouldYield。shouldYield 主要在 **evalPass（:560）** 和
   非默认 rolloutPolicy 的 cheapMove 路径生效。这决定了本 A/B 的信号强度可能较弱，
   但不影响它作为"语义收口"的价值。
5. 历史 A/B 工具：`tools/ab_collide.mjs`（同档碰撞，`--flag <GD_*>` + `--engine v2`）、
   `tools/v2_ab_test.mjs`、`tools/v2_ablation.mjs`。
6. 账本：`dsh.experiments.json` → `experiments`（36 条）；门禁 `tools/check_experiments.mjs`。
   登记格式参考现有条目（flag 全局唯一、retired 需 evidence、AUTHORITATIVE_FLAGS 同步）。
7. 确定性自检：`node tools/check_determinism.mjs`（应 12/12）；契约自检 `node tools/check_contract.mjs`
   （应 14/14）；`npm test`（L0 16/16）。

---

## 三、执行步骤（严格顺序，一次一个变更）

### 第 0 步：先定实验登记 flag（避免污染既有开关）

本次**不新增 `GD_*` 生产开关**（因为目标是"换掉默认"，不是"加一个可开关项"）。
但为了 A/B 可碰撞、可归因，需要引入一个**临时 A/B 通道**。二选一，先与 lead 确认：

- **方案 X（推荐，改动最小）**：新增一个 env 门控 `GD_V2_YIELD_V2`，默认未设=保持 v1 口径
  （逐字节等价），设为 `'1'` 时 `policy.shouldYield = shouldYieldToPartnerV2`。
  这样 `ab_collide.mjs --flag GD_V2_YIELD_V2 --engine v2` 可直接碰撞。
  判定后按 §11.2 三清理（若中性/负向）或落地默认（若显著正向）。
- **方案 Y（若不想加开关）**：直接改 `base.js:188` 为 V2 口径，用
  `tools/v2_ab_test.mjs` 的"左/右"机制做引擎级对比。代价：无 flag、归因不如 X 干净。

> 本提示词默认走**方案 X**。若你在执行时判断 Y 更合适，先说明理由再动。

### 第 1 步：记录基线（红线：默认逐字节等价）

- 确认 `git status` 干净（或只含你要改的文件）。
- 固定 seed + 固定牌局，跑 v2 默认档位 `decide(game, seat, tier)` 输出哈希，
  存 `/tmp/v2-yield-baseline.json`。改完（flag 未设时）必须逐字节一致。

### 第 2 步：实现方案 X 的门控（默认未设=不变）

- 在 `engines/v2/base.js` 的 `decideWithMCTS` 里，把 `policy.shouldYield` 改为：
  ```js
  policy: {
    decide, decideWithCfg,
    shouldYield: process.env.GD_V2_YIELD_V2 === '1'
      ? shouldYieldToPartnerV2
      : shouldYieldToPartner,   // 默认未设 = v1 口径，逐字节等价
  },
  ```
- `import` 段已同时有 `shouldYieldToPartner`（来自 shared）和 `shouldYieldToPartnerV2`（本文件），无需新增 import。
- 在 `dsh.experiments.json` 登记 `v2-yield-v2` 条目（flag=`GD_V2_YIELD_V2`，status=active），
  并把 flag 加进 `tools/check_experiments.mjs` 的 `AUTHORITATIVE_FLAGS`。
- 跑 `node tools/check_experiments.mjs` 确认登记自洽。

### 第 3 步：验证默认等价 + 门禁

- 跑第 1 步同样的确定性脚本：flag 未设时哈希必须与基线**逐字节一致**。
- `node tools/check_determinism.mjs`（12/12）、`npm test`（16/16）、
  `node tools/check_contract.mjs`（14/14）全绿。

### 第 4 步：便宜的前置信号（先别上集群）

用 `tools/ab_collide.mjs` 先跑小样本，只判断"方向有没有明显信号"：
```sh
node tools/ab_collide.mjs --games 120 --tier 4 --engine v2 --flag GD_V2_YIELD_V2 --on 1 --procs 4
```
- 若小样本已显示**显著负向**（如胜率 < 44% 且 CI 明显低于 50%）：大概率复现 `fix-yield-bomb`
  的负向结论，**停下，把信号报回 lead，不要直接上集群**。
- 若小样本**接近 50% 或方向不明**：进入第 5 步，上集群拿干净判定。

### 第 5 步：集群 A/B（仅当前置信号未否定时）

- 用集群工具（`/root/workspace/dsh-cluster/bin/cluster.mjs`，从仓库根目录运行，
  `ROOT=cwd`）跑镜像对打，规格参照既有 v2 实验（如 `v2-topguard`：tier5 镜像 400 对/800 局）。
- 判定口径沿用预注册规则（≥53% 且 CI 低端 >50% = 正向；≤47% 且 CI 高端 <50% = 负向；否则中性）。

### 第 6 步：按结果收口

- **中性/负向**：按 §11.2 三清理（代码回退到 flag 未设=逐字节等价、账本 retired + evidence、
  flag 移出 AUTHORITATIVE_FLAGS / 保留但标注退役），把"v2 的 MCTS 让权保持 v1 口径是有益的"
  这条结论落纸（对齐 `fix-yield-bomb` 的既有 conviction）。
- **显著正向**：落地默认（删 flag、`base.js:188` 直接写 V2 口径），更新治理文档 P-3 清单
  的遗留项标注（从"待 A/B"改为"已切换"）。

---

## 四、红线（违反即打回）

1. **默认逐字节等价**：flag 未设时，v2 输出必须与改前完全一致。加开关不允许改默认行为。
2. **不碰 v1**：本次只改 `engines/v2/base.js` + 账本登记。绝不改 `shared/decision_base.js`、
   `engines/v1/*`、`foundation/*`。
3. **不擅自上集群**：必须先跑第 4 步前置信号；若已显著负向，停下报告，不烧集群算力。
4. **一个 flag 一个变量**：`GD_V2_YIELD_V2` 只控制 shouldYield 这一件事，不夹带其它改动。
5. **一次一个变更**：不做"顺手"的其它重构。

---

## 五、完成后交付

1. 报告 `reports/v2-yield-switch-<日期>.md`，写清：改前 HEAD、diff、基线哈希（逐字节一致）、
   前置信号结果、集群结果（若有）、最终判定、收口动作（三清理 or 落地默认）。
2. 把结论同步到：
   - `docs/guanlan-06-reports.md` 索引表新增一行；
   - `docs/guandan-l0-governance.md` P-3 清单里 `base.js:188` 遗留项标注更新（"待 A/B"→结果）。
3. **不要** commit 到 prod、不要部署、不要重启服务；本地改动 + 门禁验证后把结论报回 lead 会话。
