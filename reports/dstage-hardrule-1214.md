# D 阶段第一积木：MCTS 硬规则阈值参数化报告（2026-12-14）

## 0. 一句话结论
把 `shared/mcts.js` 的 `decideMCTS` 硬规则 3 阈值（对手剩 ≤3 张必压）参数化为受控开关
`GD_MCTS_BLOCK_AT`（默认未设→3，逐决策读 env），本轮只做**接线 + 本机轻量验证**，
默认路径逐字节等价；棋力结论待集群 A/B（≥400 对镜像），未在本机烧全量。

## 1. 治理前置
- ABCD 路线图：A 能力层解耦 ✅、B 旋钮 A/B ✅、C 风格进 rollout ✅（集群 400 对 49.4%
  CI[45.9,52.8] 中性 → 开关按 §11.2 退役、引擎回退 `1e87ea3` 逐字节一致、§七 rollout
  中立性红线维持）；D 为最后一维「新增积木」。
- 用户 2026-12-14 拍板：从易到难先做硬规则层，一次只动一个；默认逐字节等价、不重启生产、
  新 `GD_*` 严格走 §11.1。
- 与 §七（rollout 中立性）关系：本次改的是**我方决策的硬规则阈值**，不是 rollout 的世界
  模拟策略；不触碰中立性红线。
- 为何不用现成的 `blockAt`：`blockAt` 已登记为 v1/v2 **决策层**能力旋钮，其相关实验
  `GD_V2_TEMPO`（`dsh.experiments.json` 的 v2-tempo，结论「强度中性，不推荐默认开启」）
  已有结论。复用作新实验会串味；且 `decideMCTS` 是 shared 层，决策层 cfg 不注入此路径。
  故新开独立 flag，分层清晰、互不干扰。

## 2. 开关登记（§11.1 四项）
| 项 | 值 |
|---|---|
| flag | `GD_MCTS_BLOCK_AT` |
| default | `0`（未设）→ 阈值 3 = 改前硬编码，逐字节等价 |
| on | `4`（threshold=4，放宽必压触发面） |
| owner | `games/guandan/engines/shared/mcts.js`（`decideMCTS` 硬规则 3） |
| engine | `v1, v2`（两引擎共用 shared MCTS） |
| readTiming | `per-decision`（每次决策 `process.env` 动态读，禁模块级缓存） |
| pairing | mirror-seed，tier 4 |
| 判据 | 见 §5 |
| 账本 | `dsh.experiments.json` 第 35 条 `mcts-block-at`，`active` / `active-research` |

(a) 已在报告登记（本文件）；(b) 默认零行为变化（env 未设→3）；(c) 逐决策动态读 env。

## 3. 技术接线（最小改动，1 文件 + 账本）
`games/guandan/engines/shared/mcts.js` `decideMCTS`：
```js
const blockAtOverride = Number(process.env.GD_MCTS_BLOCK_AT);
const blockAt = Number.isInteger(blockAtOverride) && blockAtOverride > 0
  ? blockAtOverride : 3;
if (prev && oppMin <= blockAt) { ... }
```
- `Number(undefined)=NaN` → 非整数 → 回退 3；`0`/负数/小数同样回退 3（安全兜底）。
- 只改 MCTS 硬规则 3 这一条；`cheapMove` 的 `oppLeft <= 3`（rollout 快路径，:376）刻意
  **不动**——改它会破坏 rollout 中立性/逐字节等价，且不属于本次实验面。
- v1 决策层 `decision.js:231`、v2 `base.js:109` 各自的 `cfg.blockAt` 是不同层，不注入本路径。

## 4. 本机轻量验证（不烧全量）
| 验证 | 结果 |
|---|---|
| `node --check mcts.js` | OK |
| 默认轨迹 SHA（2 seed × tier4/5，409 条决策） | 改前=改后 `d8363cfd…415d05a7` ✅ 逐字节等价 |
| `GD_MCTS_BLOCK_AT=4` 轨迹 | SHA `a1e20370…c6826c3` ≠ 默认 → **DIFF_CONFIRMED**（闸门活） |
| 契约 `check_contract` 14/14 | ✅ |
| 模块 `check_l0_modules` 16/16 | ✅ |
| 确定性 `check_determinism` 12/12 | ✅ |
| 账本 `check_experiments` | ✅ 35 条自洽；新增 `GD_MCTS_BLOCK_AT` 为非权威 NOTE（预期） |
| 全量 A/B ≥400 对 | **不在本机跑**，换集群 |

## 5. TODO（下一会话接）
- 集群 A/B：`GD_MCTS_BLOCK_AT=4` ON vs 默认 3 OFF，≥400 对镜像 + 空对照 + 归属自检。
- 预注册判据：ON 胜率 ≥53% 且 CI 下界>50% ⇒ 正向再议默认放宽；≤47% 且 CI 上界<50%
  ⇒ 负向按 §11.2 退役；否则 inconclusive 保持默认 3。
- 结论落纸（回填 `conclusion`/`status`），按 §11.2 处理；本轮不涉及生产部署/重启。

## 6. 双端同 hash 提交记录（2026-12-14 00:56 CST）

按 `docs/L1-HANDOFF.md` §3 的 `commit-tree` 成对提交流程，两端同 hash：

| 项 | 值 |
|---|---|
| 功能提交 HEAD（两端一致） | `f27e1e81dd4b58196a4482b51ac6d6f244320870` |
| TREE（两端一致） | `c6d41781230e8a7b7593e42429ceee042d39b681` |
| BASE（改前 HEAD） | `51f436f59663979b6623dfe3930a5b4ce94fd25b` |
| 提交说明 | D阶段第一积木：MCTS硬规则阈值参数化为GD_MCTS_BLOCK_AT(默认3逐字节等价,逐决策读env)+账本登记+报告 |
| 作者/日期 | L0-canonical / 2026-12-14T00:56:00+08:00 |
| 核对 | 两端 HEAD/TREE 逐字节一致、工作树 0 changes；生产未重启 |

说明：本段记录的是功能提交 `f27e1e81`。补记本段本身产生的"文档更新提交"不再回写本报告，避免提交 hash 无限递归。

---

DSTAGE_WIRED_PENDING_AB
