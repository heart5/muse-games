# 集群 A/B 工具缺陷：--engine 未透传导致 v2 实验全部失效

- 日期：2026-12-11
- 严重性：**高**（影响此前多个 v2 实验结论）
- 状态：已修复，待重跑受影响的实验

## 一、缺陷

`tools/ab_worker.mjs` 在 fork `tools/ab_collide.mjs --sub` 时，
**没有解析也没有透传 `--engine`**：

```js
// 修复前
fork('ab_collide.mjs', ['--sub', '--start', ..., '--tier', ..., '--flag', ..., '--on', ...])
//                                                              ↑ 没有 --engine
```

而 `ab_collide.mjs:22` 是 `const ENGINE = arg('engine', 'v1')`，默认 **v1**。

### 后果链

1. 集群 `--task ab --engine v2` 传下去后，`ab_worker` 丢弃 `--engine v2`；
2. `ab_collide` 回落 `v1`，**实际一直在跑 v1 引擎**；
3. `GD_V2_*` 开关只在 v2 引擎里读，v1 完全不读；
4. 于是两臂完全相同 → 胜率恒为 **50.0%**，看起来像"中性结论"，实则是**空对照**。

## 二、证据

- 负对照：`GD_V2_COMPO`（已知会改变行为，历史记录 -8~-9 点）
  走同一路径，结果 **50.0% (200:200)** —— 与 `GD_V2_OWNBASE` 完全一样。
  一个已知有效的开关也测出 50%，证明差异根本没被测量。
- 代码核对：`grep "'--engine'" tools/ab_worker.mjs` → **无匹配**。

## 三、受影响的结论（须重跑）

| 实验 | 原记录 | 实际状态 |
|---|---|---|
| `GD_V2_TEMPO` | 50.0% (400:400)，"中性" | **无效**（跑的是 v1，flag 不读） |
| `GD_V2_TOPGUARD` | 50.0% (400:400)，"中性" | **无效**（同上） |
| `GD_V2_OWNBASE` | 50.0%；tier5 50.0% | **无效**（同上） |
| `GD_FIX_YIELD_BOMB` | 46.1% (369:431), p=0.028 | **有效**（该 flag 在 v1 路径生效，且引擎本就是 v1） |

注：`GD_FIX_YIELD_BOMB` 不受影响——它属于 v1 路径，`--engine v1` 与默认一致。

## 四、修复

`tools/ab_worker.mjs`：
- 新增 `const engine = arg('engine', process.env.AB_ENGINE || 'v1');`
- fork 参数补 `'--engine', engine`

## 五、教训

1. **负对照是必需的**：任何"恰好 50%"的 A/B 结果都应先用一个已知有效的开关验证工具能测出差异。
2. 精确 50:50（如 400:400、200:200）是**工具失效的强信号**，不是"完美中性"。
3. 本轮已因此修正三轮结论（tempo/topguard/ownbase），须全部重跑。

## 六、待办

- [ ] 重跑 `GD_V2_OWNBASE`（tier4/tier5）
- [ ] 重跑 `GD_V2_TEMPO`、`GD_V2_TOPGUARD`（复核是否真的中性）
- [ ] 修复单机 `ab_collide --games N` 返回 `NaN 局` 的独立缺陷
