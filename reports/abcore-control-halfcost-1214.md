# 空对照算力修复 · `runMirrored` 的 bothOld 重复计算（2026-12-14）

> 定位：修 `tools/ab_core.mjs` 里空对照把同一局棋算两遍的浪费。**算力减半，结果不变。**
> 发现于 T1-S4 尝试跑空对照时（`reports/v2-tier4-perf-diagnosis-1214.md`）。

---

## 1. 问题

`runMirrored` 的空对照（`bothOld`）分支里：

```js
const assignments = fixedOnEven === undefined ? [true, false] : [fixedOnEven];
for (const onEven of assignments) {
  const even = (bothOld || !onEven) ? offValue : onValue;
  const odd  = (bothOld || onEven) ? offValue : onValue;
  // ...
}
```

`bothOld` 时无论 `onEven` 取 true 还是 false，`even` 和 `odd` 都是 `offValue` ——
**两次循环的配置完全相同**。而计分只认 `onEven=true` 那次：

```js
if (bothOld) {
  if (onEven) { if (evenWon) highWin++; else lowWin++; }
}
```

所以第二次循环是**纯粹的重复计算**。

## 2. 实测证据

用 `runGame` 探针统计真实调用次数（v1 tier1、20 对）：

| | games | 胜负 | runGame 调用 |
|---|---|---|---|
| 修复前 | 20 | 10:10 | **40** |
| 修复后 | 20 | 10:10 | **20** |

另外直接验证：同 seed、同配置连续跑两次，`winnerSeat` 完全相同（0 vs 0）。

## 3. 修复

```diff
- const assignments = fixedOnEven === undefined ? [true, false] : [fixedOnEven];
+ // bothOld 时两侧 flag 完全相同，跑两次是同一局棋的重复计算；只跑一次直接省一半算力。
+ // 非 bothOld 的正式 A/B 必须保留 [true,false]（翻座位 + 换归属才是配对镜像）。
+ const assignments = bothOld
+   ? [fixedOnEven === undefined ? true : fixedOnEven]
+   : (fixedOnEven === undefined ? [true, false] : [fixedOnEven]);
```

## 4. 验证

| 项 | 修复前 | 修复后 | 判定 |
|---|---|---|---|
| 空对照 20 对 | games=20, 10:10, 40 次调用 | games=20, 10:10, **20 次调用** | ✅ 结果不变，算力减半 |
| 正式 A/B 3 对 | 6 次调用 | **6 次调用** | ✅ 配对镜像逻辑未被破坏 |
| `npm test` | — | **155/155** | ✅ |
| 契约 / 模块 / 账本 | — | 14/14 · 16/16 · 37 条自洽 | ✅ |

## 5. 意义

对 T1-S4：空对照从「80 对 = 160 局」降为「80 对 = 80 局」，直接省掉一半算力。
在 v2 tier4 单局约 5 分钟的前提下，这是能否跑动实验的关键优化。

**注意**：本修复不改变任何实验结论——因为被跳过的那次循环本来就没有被计分。

## 6. 附带发现：小样本空对照的波动

早期用 6 对跑空对照得到 66.7%（4:2）而判定「门禁未过」，是**样本量不足**导致的误判：
6 对时胜负差 1 局就是 ±16.7 个百分点，远超 `complementBand=0.08`。
同一实验用 20 对跑就得到 10:10（50%）。
> 教训：空对照判负前先看样本量，别拿几个样本就下"门禁坏了"的结论。
