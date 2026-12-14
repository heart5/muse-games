# 方案 1 执行提示词：v2 档位配置与 v1 解耦（v2 专属 CFG）

> 本提示词由 lead 会话生成，供新会话直接执行。目标是"彻底解耦"的最后一公里：
> 让 v2 不再继承 v1 的档位评分量纲（CFG 表）。代码引用层面 v1/v2 已经零交叉，
> 唯一致命隐性耦合是两者共用 `shared/decision_base.js` 里的同一张 CFG 表。

---

## 一、背景（你要做的事）

两个引擎的决策代码已经彻底解耦（v2 不 import 任何 `engines/v1/*`），
但它们仍共用 `games/guandan/engines/shared/decision_base.js` 里的同一张 `CFG` 档位表。
这张表是 **v1 历史 A/B 拟合出的量纲**（bombFloor / noise / tieEps / thrift / blockAt 等，
每档数值都带 v1 实验注释），`v2/base.js:25` 和 `v2.js:17` 直接 import 了它。

**后果**：改 v1 的档位 = 悄悄改 v2；v2 无法独立调自己的档位。这与"两个引擎独立发展"冲突。

**本次目标**：给 v2 建一张自己的档位表（`engines/v2/cfg.js`），
把 v2 从共享 CFG 上切下来；`foundation/`、`shared/mcts.js`、`rules.js`、`evaluation.js`
这些**客观底座继续共享**（它们不是耦合，是"两个数独 solver 共用棋盘规则"）。

---

## 二、事实清单（已核实到 file:line，动手前可复验）

### v2 当前从 shared/decision_base.js import 的符号（两处）

1. `games/guandan/engines/v2/base.js:25`
   ```js
   import { CFG, tierCfg, effectiveCfg, TYPE_HARDNESS, isBombType, shouldYieldToPartner } from '../shared/decision_base.js';
   ```
2. `games/guandan/engines/v2.js:17`
   ```js
   import { CFG } from './shared/decision_base.js';
   ```

### 这些符号的归属分类（解耦边界）

| 符号 | 性质 | 处置 |
|---|---|---|
| `CFG`（档位表） | **v1 历史拟合量纲** | 抽到 v2 专属 `cfg.js`，v2 不再引用共享版 |
| `tierCfg` | 档位查表函数（读 CFG） | 随 CFG 一起进 v2 `cfg.js`（或让 v2 直接 `CFG[Math.max(1,Math.min(5,Math.floor(t)))]`） |
| `effectiveCfg` | 档位 + 风格旋钮覆盖合并 | 随 CFG 一起进 v2 `cfg.js`（依赖 `STYLE_CFG_KNOBS`，见下） |
| `TYPE_HARDNESS` | 牌型难压程度（**客观属性**） | ✅ 保留共享（v2/base.js:140 用它，是客观牌型事实） |
| `isBombType` | 牌型是否炸弹（**客观属性**） | ✅ 保留共享（v2/base.js:69,110 用它） |
| `BOMB_TYPES` | 炸弹牌型集合（**客观属性**） | ✅ 保留共享（isBombType 内部用） |
| `shouldYieldToPartner` | **v1 的让权硬规则口径** | ⚠️ 见下方"隐性耦合点" |

### ⚠️ 隐性耦合点（最容易漏，必须处理）

`v2/base.js:58` 已经定义了 v2 自己的让权函数 `shouldYieldToPartnerV2`，
但 `v2/base.js:188` 注入给 MCTS 的 policy 里却写的是：

```js
policy: { decide, decideWithCfg, shouldYield: shouldYieldToPartner },  // ← v1 口径！
```

也就是说 **v2 的 MCTS 搜索让权走的还是 v1 的让权规则，不是它自己的 V2 版**。
这是"代码解耦了、语义还耦合着"的典型残留。

**处置（二选一，见"红线"）**：
- 若追求"默认逐字节等价"（推荐，本步红线）：**本次先不动它**，只在 `cfg.js` 里留注释标注
  "MCTS policy.shouldYield 仍指向共享 v1 口径，切换成 shouldYieldToPartnerV2 属独立 A/B 变更"。
- 若要一并切：属于**行为变更**，必须单独立项做 A/B，禁止在本步顺手改。

### v2 当前在用的档位数值（`shared/decision_base.js:24-29`，需逐字复制为 v2 起点）

```js
1: { mode:'naive',  noise:0.60, decomp:false, teamplay:false, endgame:false, countCards:false, blockAt:0, bombFloor:0.10, bombGuard:false, tieEps:0,  thrift:0 },
2: { mode:'simple', noise:0.30, decomp:false, teamplay:true,  endgame:false, countCards:false, blockAt:0, bombFloor:0.80, bombGuard:true,  tieEps:0,  thrift:0 },
3: { mode:'decomp', noise:0.16, decomp:true,  teamplay:true,  endgame:true,  countCards:false, blockAt:3, bombFloor:0.65, bombGuard:true,  tieEps:0,  thrift:0 },
4: { mode:'decomp', noise:0.08, decomp:true,  teamplay:true,  endgame:true,  countCards:true,  blockAt:4, bombFloor:0.80, bombGuard:true,  tieEps:8,  thrift:0, singleDigest:6, mcts:true, mctsWorlds:25, mctsBudget:80, belief:false },
5: { mode:'decomp', noise:0,    decomp:true,  teamplay:true,  endgame:true,  countCards:true,  blockAt:5, bombFloor:0.50, bombGuard:true,  tieEps:12, thrift:0.2, singleDigest:6, mcts:true, mctsWorlds:25, mctsBudget:80, belief:true },
```

### effectiveCfg 依赖 `STYLE_CFG_KNOBS`

`shared/decision_base.js:16` 的 `effectiveCfg` 用了 `STYLE_CFG_KNOBS`（来自
`capabilities.js`，即 `['bombFloor','blockAt','teamplay','thrift','noise']`）。
v2 抽 `effectiveCfg` 时，这个 import 从 `capabilities.js` 照旧拿即可（它是能力层，继续共享）。

---

## 三、执行步骤（严格按顺序，一次只做一个变更）

### 第 0 步：先跑基线（红线：默认逐字节等价）

动手前先记录当前 HEAD 的 v2 决策指纹，改完必须完全一致。具体：
- 确认 `git status` 干净（或只含你本次要改的文件）。
- 跑一次 v2 决策的确定性基线（用仓库已有的确定性验证入口；若无现成入口，
  用 `node -e` 载入 `engines/v2.js`，固定 seed + 固定牌局，对默认档位记下
  `decide(game, seat, tier)` 的完整输出序列做哈希，存进本报告同目录）。

### 第 1 步：新建 `games/guandan/engines/v2/cfg.js`

内容：
- 把 `CFG` 表**逐字复制**（见上文数值，含全部键值，一字不改）。
- 复制 `tierCfg`、`effectiveCfg` 函数体（语义一致，只改 import 路径）。
- `effectiveCfg` 里对 `STYLE_CFG_KNOBS`、`GD_STYLE_DEBUG` 的引用照旧。
- 导出：`CFG, tierCfg, effectiveCfg`。
- 文件头注释写明：这是 v2 专属档位表，起点 = 从 shared/decision_base.js 逐字复制的
  快照（日期 + 源行号），此后 v2 调档只动这里，不影响 v1。

### 第 2 步：改 `v2/base.js:25` 的 import

```js
// 从
import { CFG, tierCfg, effectiveCfg, TYPE_HARDNESS, isBombType, shouldYieldToPartner } from '../shared/decision_base.js';
// 改为（拆两段）
import { CFG, tierCfg, effectiveCfg } from './cfg.js';
import { TYPE_HARDNESS, isBombType, shouldYieldToPartner } from '../shared/decision_base.js';
```

> 注意：`shouldYieldToPartner` 仍从 shared 引入（因为 base.js:188 还在用它，本步不动它）。

### 第 3 步：改 `v2.js:17` 的 import

```js
// 从
import { CFG } from './shared/decision_base.js';
// 改为
import { CFG } from './v2/cfg.js';
```

### 第 4 步：复核 `shared/decision_base.js` 是否仍被 v1 正常使用

v1 的 `decision.js:6` 仍 import 共享版，不要动 shared 文件本身（除非清理死导出，
且先确认无消费者）。本步只需确认改动后 v1 行为不变。

### 第 5 步：跑第 0 步同样的确定性基线

- v2 默认档位（不设任何 `GD_V2_*`）输出必须**逐字节一致**（0 差异）。
- v1 决策输出也必须**逐字节一致**（本步理论上不动 v1，但共享层消费方变了，要验）。
- 若出现差异：停下，逐行排查是复制时改了数值还是 import 路径导致行为漂移。

---

## 四、红线（违反即打回）

1. **默认逐字节等价**：本步是纯重构，不允许任何行为变化。v2 默认档位、v1 全部输出
   前后必须哈希一致。任何"顺手优化"都不做。
2. **不碰引擎决策逻辑**：只动"档位表放哪"，不改评分公式、不改让权规则、不改 MCTS。
3. **不碰 `shouldYield: shouldYieldToPartner`（base.js:188）**：那是 v1 口径残留，
   切到 V2 版是独立 A/B 变更，本步禁止顺手改。
4. **不碰 `shared/decision_base.js` 的 CFG 导出**（除非确认 v1 已不再需要——但 v1 仍需要）。
5. **一次一个变更**：只做"v2 专属档位表"这一件事，不夹带其它重构/清理。

---

## 五、完成后交付

1. 一个报告文件（放到 `reports/`，命名 `v2-cfg-decoupling-<日期>.md`），写清：
   - 改前 HEAD、改后 diff 摘要；
   - 确定性基线两次结果（哈希一致 / 0 差异）；
   - `cfg.js` 的起点快照来源（shared/decision_base.js 的哪些行、什么日期）；
   - 遗留项：`base.js:188` 的 shouldYield 仍指共享 v1 口径（留待独立 A/B）。
2. 把"v2 现在有自己的档位表，改 v2 档位不再影响 v1"这句话连同证据写进治理文档
   的对应位置（若该文档不在本仓库，先记录到报告里，等 lead 会话统一落文档）。
3. **不要**自己 commit 到 prod、不要自己部署、不要自己跑集群实验；只做本地改动 + 门禁验证，
   把结论报回。
