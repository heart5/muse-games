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

- [x] 重跑 `GD_V2_OWNBASE`（tier4/tier5）——tier4 已重跑（45.6%，弱 4.4 点，p=0.013）
- [ ] 重跑 `GD_V2_TEMPO`、`GD_V2_TOPGUARD`（复核是否真的中性）
- [ ] 修复单机 `ab_collide --games N` 返回 `NaN 局` 的独立缺陷

## 七、后续加固（2026-12-11 下午，端到端同链路）

同一事故暴露的"门禁覆盖不到 worker 链路"盲区，当日下午修复并验证：

1. **ab_worker.mjs** 新增门禁模式：`--selfcheck`/`--control` 不分片，fork
   ab_collide 顶层门禁跑真实自检/空对照，verdict 与退出码透传（集群门禁从此
   默认走 task.worker，与正式跑同链路）。
2. **ENGINE-ECHO 回声（opt-in `--echo`）**：ab_collide 子进程首行报告实际收到的
   引擎；ab_worker 分片父进程逐一比对，不符 → 退出码 3 且不输出 N1。
   "fork 丢参 → 默认值回落"从此在分片层即时显形。
3. **experiment_worker.mjs** `--selfcheck` 补真实归属自检 verdict（此前只开探针
   不判定，跑了但恒过）；禁止与父分片同跑（会吞 verdict 行）。
4. **dsh-cluster**（仓库 v1.1.0）：门禁目标改 `task.selfcheck || task.worker`；
   新增 `engine-mismatch` 入口预检——flag 声明了 engine 而请求引擎不符时
   在锁/同步/节点连接之前拒绝（本报告 §五 已证互补门禁抓不住死 flag，
   引擎口径只能靠声明预检）。

验证：门禁经 worker 链路 N=6 SELFCHECK ✅ 退出码 0；`GD_V2_COMPO×v1` 预检
拒绝（事件流 `engine-mismatch`）；分片路径 `--echo` 回归 N1 正确；
死 flag 自检负测试确认互补陷阱存在（预检必要性实证）。
