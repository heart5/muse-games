# v2 档位配置与 v1 解耦（v2 专属 CFG）· 执行报告（2026-12-14）

> 任务来源：lead 会话生成的《方案 1 执行提示词：v2 档位配置与 v1 解耦（v2 专属 CFG）》。
> 性质：**纯重构**，不是 A/B 实验，不改任何评分公式/旋钮数值/让权规则/MCTS。
> 目标：v2 不再继承 v1 历史拟合的档位量纲（CFG 表），改 v2 档位不再影响 v1。
> 红线：默认逐字节等价；一话题一会话；不 commit、不部署、不跑集群。

## 一、背景与边界

两个引擎的决策代码已经彻底解耦（v2 不 import 任何 `engines/v1/*`），
但 v2 仍从 `games/guandan/engines/shared/decision_base.js` 读同一张 `CFG` 档位表
（v1 历史 A/B 拟合量纲：`bombFloor / noise / tieEps / thrift / blockAt` 等）。
本次把这张表逐字复制为 v2 专属表 `engines/v2/cfg.js`，切断这条隐性耦合。

继续共享的**不是耦合**、本次不动：`foundation/{rng,enumeration,endgame,belief}.js`、
`shared/mcts.js`、`rules.js`、`evaluation.js`（客观底座＝两个 solver 共用棋盘规则），
以及 `shared/decision_base.js` 中的客观牌型属性 `TYPE_HARDNESS / BOMB_TYPES / isBombType`。

> 注：Joplin《掼蛋ABCD收口后整体核查与收尾建议(1214)》建议「停止搜刮式小步 A/B」。
> 本次不是小步 A/B，而是一次性消除结构性隐性耦合（改 v1 档位仍会悄悄改 v2 的风险），
> 且全程默认逐字节等价、无集群开销，与该战略判断不冲突。

## 二、改前基线（第 0 步）

- 改前 HEAD：`2dc5f4efaa9005aebfc1389db0101389113c559f`（工作树当时另有 3 处未提交变更，
  均为其它会话的知识/文档产出：`docs/guanlan-06-reports.md`、
  `reports/candidate-ranker-100x-1214.md`、`reports/v2-cfg-decoupling-prompt.md`；本次未碰）。
- 基线取法：因工作树已有改动，用 `git archive HEAD | tar -x -C /tmp/v2cfg-before`
  导出改前干净代码作对照。同一脚本 `/tmp/v2cfg-snapshot.mjs` 分别跑改前/改后两棵树，
  对比 v2 低档全对局 3 组、v2 高档（tier4/5）MCTS 单步 3 次、v1 低档全对局 3 组、
  v1 高档单步 3 次、v1 CFG 表 SHA。
- 改前快照 SHA 汇总（v2low / v2high / v1low / v1high 各 3 项，v1cfg）：
  - v1cfg SHA：`3023ba9e5bcbddf3ce3344fd637705946b7640d59bed7b07300dbda798e49fa0`
  - v2low：`fbb4738f…` / `5130995b…` / `a82cdec4…`
  - v2high：`d5a13b25…` / `60b67f53…` / `724eebe9…`
  - v1low：`404a9c02…` / `c30dcb00…` / `8d0c3f13…`
  - v1high：`e9975bed…` / `60b67f53…` / `d9d93471…`
  （完整 64 位见 `/tmp/snap-before.json`；临时脚本/快照不入仓库。）

## 三、变更内容（第 1~3 步）

1. **新增** `games/guandan/engines/v2/cfg.js`（66 行）：从
   `shared/decision_base.js:18-64` 逐字复制 `CFG`（5 档全部键值、含 v1 实验注释）、
   `tierCfg`、`effectiveCfg`；仅 import 路径改为从 `../../capabilities.js` 取
   `STYLE_CFG_KNOBS`（能力层，继续共享）。文件头注明起点快照来源、日期、源行号，
   并标注遗留项（base.js:188 的 shouldYield）。
2. **改** `engines/v2/base.js:25`：一条 import 拆两段——
   `CFG / tierCfg / effectiveCfg` 改从 `./cfg.js` 引入；
   `TYPE_HARDNESS / isBombType / shouldYieldToPartner` 仍从 shared 引入（遗留项保留）。
3. **改** `engines/v2.js:17`：`import { CFG } from './shared/decision_base.js'`
   → `from './v2/cfg.js'`。

未碰 `shared/decision_base.js`，未碰任何评分公式/阈值/让权/MCTS，未碰 v1 代码。

改后 diff 摘要：`v2.js` 1 行替换；`v2/base.js` 1 行 import 拆成 4 行（含 2 行注释）；
新增 `v2/cfg.js` 66 行。`node --check` 三个文件全部 OK；v2 目录零 `engines/v1/*` import。

## 四、改后验证（第 4~5 步）

**A. 同一脚本双树对比——全部逐字节一致（0 差异）：**

| 维度 | 结果 |
|---|---|
| v1cfg SHA | `3023ba9e…` 前后一致 |
| v2low（3 组低档全对局） | 3/3 SHA 完全一致 |
| v2high（3 次高档 MCTS 单步） | 3/3 SHA 完全一致 |
| v1low（3 组低档全对局） | 3/3 SHA 完全一致 |
| v1high（3 次高档单步） | 3/3 SHA 完全一致 |

`diff /tmp/snap-before.json /tmp/snap-after.json` → 空（IDENTICAL ✅）。

**B. CFG 表直接逐键比对：**

- `JSON.stringify(v2.CFG) === JSON.stringify(shared.CFG)` → `true`（SHA 同为 `3023ba9e…`）
- `tierCfg('bogus')` 两版一致；`effectiveCfg(4, {bombFloor:0.1, topNext:1, unknown:2})`
  两版一致（覆盖/忽略/topNext debug 语义逐字相同）。

**C. 仓库现成门禁：**

- `npm test` → L0 模块自检 **16/16** 通过；实验声明自检 36 条自洽，retired 无生产分支。
- `node tools/check_determinism.mjs` → 确定性自检 **12/12** 组两次逐字节一致。

结论：v2 默认档位、v1 全部输出前后哈希一致；本次重构零行为变化。

## 五、遗留项（明确不在本步范围）

1. `engines/v2/base.js:188` 注入 MCTS 的 `policy.shouldYield` 仍指向共享的 v1 口径
   `shouldYieldToPartner`；v2 自有 `shouldYieldToPartnerV2` 同文件 :58 已定义但未用。
   切换到 V2 版是**行为变更**，须单独立项 A/B（或走治理 §11.1 登记），本步禁止顺手改。
   `cfg.js` 文件头已留注释标注。
2. `engines/v2/base.test.js:7` 仍从 shared 导 `effectiveCfg`（测的是 v1 仍在用的共享实现，
   行为未变）。若将来 v2 测试要锁自己的表，可另起一步改指向 `./cfg.js`，本步不动。
3. 治理文档里「v2 现在有自己的档位表，改 v2 档位不再影响 v1」这句话，
   按提示词要求先记在本报告；若治理文档在本仓库，由 lead 会话统一落文档；
   若不在（如 Joplin 侧），同样留给 lead 会话汇总落纸。

## 六、交付与纪律核对

- 本会话只动 3 个引擎文件（1 新增 2 修改）+ 本报告，未碰生产、未 commit、
  未跑集群实验、未重启任何服务。
- 工作树原有的 3 处其它会话变更保持原样、未覆盖。
- 报告路径：`reports/v2-cfg-decoupling-1214.md`。

V2_CFG_DECOUPLING_DONE
