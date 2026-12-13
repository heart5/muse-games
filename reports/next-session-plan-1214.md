# 掼蛋项目现状核查与收尾建议（2026-12-14 总控）

> 定位：对 ABCD 路线图收口后的项目做一次整体核查，发现问题、给出建议，并落纸供新会话落实。
> 本文只列「待办」与「结论」，权威现状仍以 `docs/L1-HANDOFF.md` §七 与 `guanlan-03-axes.md` 为准。

## 一、整体结论：项目健康，ABCD 路线图已全部收口

- **A 能力层解耦**（2026-12-12）：✅ MCTS 变纯搜索积木，默认逐字节等价。
- **B 旋钮 A/B**（2026-12-13）：✅ worlds/topK/maxSteps/timeBudget 四组全部有结论，默认 5/40 最稳，B 收口。
- **C 风格进 rollout**（2026-12-14）：✅ 集群 400 对中性 49.4%，按 §11.2 退役，rollout 中立性红线维持。
- **D 新增积木**（2026-12-14）：✅ 三项积木全部收口——
  - 硬规则阈值 `GD_MCTS_BLOCK_AT`：中性 49.6% 退役；
  - EG2 对抗解 `GD_V2_EG2`：负向 38.8% 坐实（复现历史 38.5%），连 P-1 本体一起删；
  - 信念 ESS 阈值 `GD_BELIEF_ESS`：中性 51.4% 退役，代码逐字节还原。

**门禁现状（本机 dev 实测全绿）**：契约 14/14、账本自检 36 条自洽、retired 无生产分支。
生产端 HCX HEAD = `6f935bf`，工作树干净，与 dev HEAD 一致。

## 二、发现的问题（1 个收尾缺口 + 2 个格式瑕疵）

### 问题 1（主）：belief-ess 退役的收尾改动未提交、未同步生产

dev 工作树有 6 个文件处于**未提交**状态，内容都是 belief-ess 退役的正确落纸，但卡在 working tree：

| 文件 | 未提交内容 |
|---|---|
| `reports/belief-ess-1214.md` | 新增（untracked），完整报告 |
| `dsh.experiments.json` | 新增 belief-ess 条目（status=retired） |
| `dsh.cluster.json` | belief-ess 移出 activeFlags、进 retired |
| `games/guandan/L0_CONTRACT.json` | belief.js 哈希 note 补记（哈希值未变） |
| `docs/guandan-l0-governance.md` | §十一退役清单补 `GD_BELIEF_ESS` 行 |
| `tools/check_experiments.mjs` | AUTHORITATIVE_FLAGS 补 `GD_BELIEF_ESS` |
| `reports/mcts-roadmap-abcd-1213.md` | D 阶段关闭结论回填 |

后果：生产端停在 `6f935bf`，**没有 belief-ess 的退役记录**（账本/契约 note/治理清单都缺这一条）。
门禁虽在 dev 全绿，但生产端文档与 dev 不一致，违反「双端同 hash」纪律。

### 问题 2（小）：两个 JSON 文件末尾换行符被误删

`dsh.experiments.json`、`games/guandan/L0_CONTRACT.json` 末尾以 `}` 结尾、缺 `\n`。
不影响 JSON 解析，但会污染 diff、且 `check_experiments`/未来脚本若按行处理可能踩坑。提交前补回换行符。

### 问题 3（观察）：`GD_MCTS_BLOCK_AT` 退役后仍出现在账本自检 NOTE 里

`check_experiments.mjs` 输出的「账本额外项（非权威清单）」里仍含 `GD_MCTS_BLOCK_AT`，
但它已退役。这是历史登记方式差异（dstage 未把它加进 AUTHORITATIVE_FLAGS 就退役了），
属**无害的文档噪音**，不是功能缺陷。若追求整洁可在下次顺手把它从 NOTE 归类为「已退役权威项」，
但**非必要、勿为它单独动代码**。

## 三、建议（按优先级）

### 建议 1（立即）：完成 belief-ess 退役的双端成对提交

按 `docs/L1-HANDOFF.md` §3 的 `commit-tree` 流程，把上述 6+1 个文件的改动在 dev 提交，
再同步到生产、两端同 hash。步骤：

1. 补回 `dsh.experiments.json`、`L0_CONTRACT.json` 末尾换行符（`printf '\n' >> 文件` 或编辑器补）。
2. dev 侧 `git add` 全部 7 个文件，用 `commit-tree` 成对提交（作者 L0-canonical、固定日期）。
3. 同步文件到生产（§3 的 `git ls-files -z | tar ...` 流程）。
4. 生产侧重复同一 TREE/BASE/日期/说明 `commit-tree` → `update-ref`。
5. 两端 `git rev-parse HEAD` 比对一致、`git status` 干净。
6. 生产**无需重启**（纯文档/账本/配置落纸，无引擎代码变更；belief.js 已逐字节还原，行为不变）。

### 建议 2（收尾）：落纸 + Joplin 同步

- 把 `reports/belief-ess-1214.md` 按 §11 收尾清单发布 Joplin（若尚未发）。
- 更新 `guanlan-06-reports.md` 索引（belief-ess 报告已存在，核对是否已登记）。
- `md2note sync` + `ssh tc "joplin sync"`。

### 建议 3（项目级战略判断）：ABCD 路线图已到收益天花板，建议暂停「搜刮式」新实验

这是最重要的一条综合判断。回顾整个 ABCD + D 阶段三个积木的集群 A/B 结果：

| 实验 | 结果 | 性质 |
|---|---|---|
| worlds 25→12 | 47.2% 中性 | 砍广度无收益 |
| topK 5→3 | 46.3% 负向 | 砍候选面变弱 |
| topK 5→7 | 49.5% 中性 | 加候选面无收益 |
| maxSteps 80→40 | 56.8% 正向（唯一采纳） | 砍深度噪声 |
| C 风格进 rollout | 49.4% 中性 | 风格正交无棋力 |
| D 硬规则阈值 | 49.6% 中性 | 参数化无收益 |
| D EG2 对抗解 | 38.8% 负向 | 方向封死 |
| D 信念 ESS | 51.4% 中性 | 参数化无收益 |

**结论**：MCTS 基座在当前架构下已被挖到局部最优，8 个实验中仅 maxSteps 1 个正向，
其余 7 个中性/负向。继续在「旋钮参数化 / 阈值微调 / 候选面调整」这条线上做小步 A/B，
**预期回报极低、边际递减明显**。历史也已证明：7 次手动修复全败、v4 第三引擎结构性否决、
候选排序器 ×100 重放大项目门槛高。

**建议的下一步方向（若用户要继续提升棋力，二选一，不要并行）：**
1. **大项目**：候选排序器的「×100 replay averaging 降方差」重放大（`new-session-prompt-guandan-v3.md`
   提过的 value net 方向，需要 4+ 核 / RAM≥8G 算力，产出周期长、不确定性高）。
2. **换维度**：从「搜索」转向「数据」——补 aggressive 风格样本、或采集更多 tier 分布样本，
   走风格/数据驱动的路，而不是继续压 MCTS 旋钮。

**不要做**：继续在 MCTS 旋钮上做第 9、10 个小步 A/B（预期中性）；复活 value model（A2 已删净、
AUC 25% 判死）；重启 EG2 对抗解（方向封死）；重启 v4 第三引擎（结构性否决）。

## 四、收尾清单核对（本次核查本身）

本次核查只读、未改任何代码/账本/契约，未引入新改动。产出本文件 `reports/next-session-plan-1214.md`。
真正的「动手」留给新会话按「建议 1」执行，遵循 stepwise：一次只动一个变更、先提交 belief-ess 收尾。

---

NEXT_SESSION_PLAN_1214_DONE
