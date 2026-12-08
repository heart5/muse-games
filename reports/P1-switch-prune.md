# P1 收尾：删除两个已定论实验开关

**日期**：2026-12-08
**范围**：P-1 受保护文件 `games/guandan/ai_mcts.js`
**原则**：删代码 + 删开关，生产行为零变化；两开关默认关从未生效，本次删除是「去历史包袱」。

---

## 1. 删除清单

| 开关 | 位置（删前） | 结论 | A/B 数据 |
|---|---|---|---|
| `GD_ROLLOUT_MULTI` | ai_mcts.js L320-339（含引用 GD_BOMB_TIMING 的 L324 注释） | 中性 | 50.0% / 400 对（同档碰撞），默认 0 |
| `GD_BOMB_TIMING` | ai_mcts.js L613-637：`const BOMB_TIMING` + `isBombCards` + `bombBadTiming` + `pushCand` 内调用 @L633 | 负收益 | 45.4% / 240 局（同档碰撞），默认关；关闭时 `bombBadTiming` 恒 `false`，整段是死代码 |

**行数变化**：726 → 680 行（净删 46 行 + 背景注释改写压缩）。

**工具默认名清理**：
- `tools/arena_core.mjs:37`：默认 flag 从 `'GD_BOMB_TIMING'` 改为中性 `'GD_X'`（避免工具默认指向已删开关）。
- `tools/cluster.mjs:138`：`GD_BOMB_TIMING=...` 环境变量透传保留（无害残留，不影响）。

---

## 2. 生产行为零变化验证

### 2.1 逻辑层面（删前即死代码）

| 开关 | 默认值 | 关闭时行为 | 生产路径 |
|---|---|---|---|
| `GD_ROLLOUT_MULTI` | 未设 → `false` | `if (ROLLOUT_MULTI) { ... }` 永不进 | 始终走 `groupsL` 分组逻辑，未变 |
| `GD_BOMB_TIMING` | 未设 → `false` | `bombBadTiming` 入口第一行 `if (!BOMB_TIMING \|\| ...) return false` → 恒 `false` | `pushCand` 里的过滤条件恒为 false，不执行任何剔除；等价于 `pushCand` 里没这行 |

**结论**：两个开关默认状态下，删前和删后的 `pushCand` / `cheapMove` 行为完全一致，没有任何生产路径差异。

### 2.2 运行时层面（20 局同 seed 逐字节比对）

临时脚本 `/tmp/compare_prune.mjs`：覆盖 naive / 启发式 / MCTS+信念 / 混合档，20 组 (seed, tiers)，输出 `JSON.stringify(err, steps, phase, result, hands, history)`。

```
删前   sha256(ai_mcts.js) = b4294f6a63027f85d7e41843cf07b71c1a617450d5f28f490e72911eeec8113a
删后   sha256(ai_mcts.js) = 8a4afeaa02e225f0dacaaeefbe399be1bf59159e0b2e8d2d8c85743824f13b81
sig-before.json sha256     = 20b3a11e77dbdf243d72cc5961d89eb878faa1c63b6d97c50bbba169be27808f
sig-after.json  sha256     = 20b3a11e77dbdf243d72cc5961d89eb878faa1c63b6d97c50bbba169be27808f
diff sig-before.json sig-after.json → exit 0（零字节差）
```

**20/20 局完全一致**（winner / steps / history / hands / phase / result 逐字段）。

---

## 3. 门禁结果

| 门禁 | 命令 | 结果 | exit code |
|---|---|---|---|
| 契约（更新前） | `node tools/check_contract.mjs` | 1/20 漂移（ai_mcts.js） | 1 |
| 契约（更新后） | `node tools/check_contract.mjs` | **20/20 OK** | **0** |
| L0 模块 | `node tools/check_l0_modules.mjs` | **16/16 OK** | **0** |
| 全量 | `npm run test:full` | 契约 20/20 + L0 16/16 + 确定性 12/12 | **0** |

---

## 4. 契约哈希变更

`games/guandan/L0_CONTRACT.json` — `games/guandan/ai_mcts.js` 条目：

```jsonc
// 删前
"sha256": "b4294f6a63027f85d7e41843cf07b71c1a617450d5f28f490e72911eeec8113a"
// 删后
"sha256": "8a4afeaa02e225f0dacaaeefbe399be1bf59159e0b2e8d2d8c85743824f13b81",
"note": "2026-12-08 P1-switch-prune：删除 GD_ROLLOUT_MULTI（中性 50.0%/400对）和 GD_BOMB_TIMING（负收益 45.4%/240局）两段已定论死代码；默认关从未生效，生产行为零变化，20 局同 seed 逐字节一致。见 reports/P1-switch-prune.md"
```

---

## 5. 回退策略

- 源代码回退：`git revert <commit-hash>`
- 文件级双保险：`cp /tmp/ai_mcts.before-prune.js games/guandan/ai_mcts.js`

---

## 6. 变更文件清单

| 文件 | 操作 |
|---|---|
| `games/guandan/ai_mcts.js` | 删除 46 行死代码（GD_ROLLOUT_MULTI 整段 + GD_BOMB_TIMING 整段 + 背景注释改写） |
| `games/guandan/L0_CONTRACT.json` | 更新 ai_mcts.js sha256，追加 note |
| `tools/arena_core.mjs` | 默认 flag `'GD_BOMB_TIMING'` → `'GD_X'` |

---

*本报告对应 commit：`refactor(P1): 删除两个已定论开关(GD_ROLLOUT_MULTI 中性 / GD_BOMB_TIMING 负收益)`*
