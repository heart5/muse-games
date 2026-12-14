# T1-S3 执行报告 · 进贡先验接入采样路径（2026-12-14）

> 定位：T1（进贡先验约束采样）的 **S3 阶段**——把 `tributePins()` 接进 `sampleWorld`，
> 配开关 `GD_MCTS_TRIBUTE_PINS`（默认 `'0'`），带 `validateWorld` 安全阀与失败回落。
> 上游：`reports/t1-s2-tributepins-1214.md`、`reports/t1-tribute-pins-feasibility-1214.md`。
> 结论：**已完成。默认关闭时与改动前逐字节一致；开启时约束确实生效（5/5 局行为改变）。**

---

## 1. 本步做了什么

| 项 | 内容 |
|---|---|
| 新增开关 | `GD_MCTS_TRIBUTE_PINS`，默认 `'0'`（关闭），**逐决策动态读** `process.env` |
| 新增函数 | `tributePinsEnabled()`、`applyTributePins()`、`applyTributePinsIfEnabled()` |
| 接入点 | `sampleWorld` 的**两条**采样路径（均匀采样 + 信念采样） |
| 安全阀 | 重排结果必须过 `validateWorld`，否则回退原世界 |
| 改动行数 | `mcts.js` +123 / −2（净 +121） |
| 测试 | `mcts_tribute.test.js` 扩到 **13 个用例**（原 9 + 新增 4） |

## 2. 算法：两段式「先抽离、再重发」

第一版实现用「搬一张补一张」的循环，**出了真 Bug**（10 次只命中 6~7 次），因为补牌时
可能把刚钉好的 pin 牌又搬走。改为两段式后彻底消除次序陷阱：

```
① 把 pin 牌从世界池整张抽出（记下 holder）
② 其余牌组成自由池，按「实际张数 − 已钉张数」重新随机分配
③ 再把抽出的 pin 牌塞进各自 holder 的手牌
```

优点：张数天然守恒、pin 牌绝不会被二次搬动、无循环依赖。
不成立的情形（pin 到我自己 / 牌不在池里 / 自由池不够）一律返回 `null` → 调用方回退原世界。

## 3. 踩到的三个真实问题（都记录，避免后人重蹈）

### 3.1 「搬一张补一张」的次序陷阱
第一版实现里，`movable` 初始化时排除了 pin 牌，但 pin 牌被搬走后**可能又被随机搬回**，
导致命中率只有 60~70%。→ **改为两段式算法**。

### 3.2 信念采样路径绕过了约束（覆盖盲区）
`sampleWorld` 的第一段是 `if (opts.beliefWorld) { ... return w; }` —— **提前 return**。
而 v1 的 tier4 在**残局（自己手牌 ≤14 张）会切换到信念采样**，于是约束被整个跳过。
初测「开关无效」正是这个原因。→ **把约束抽成 `applyTributePinsIfEnabled()`，
两条路径共用**。

### 3.3 测试局面造假（最有价值的教训）
我构造测试时只写了 `tributeLog` 却**没有真的搬牌**，但那牌仍在进贡方手里，
就不在 `unknownPool` 中，约束无从施加。
→ 真实流程 `game.js:160-176` 的 `submitTribute` 是 **splice + push 真的改 `game.hands`**，
测试必须复刻这个动作。
> **教训：测试夹具（fixture）必须与真实数据流一致，否则测的是自己幻想的世界。**

### 3.4 首局无进贡导致「开关无效」的假象
自测脚本跑 `createGame({seed})` 不带 `lastResult` → **首局根本没有进贡** →
`tributeLog` 为空 → pins=0 → 开关当然无效。误判了两轮。

### 3.5 抗贡分支同样导致 pins=0
即使带 `lastResult`，若进贡方合计两张大王则**抗贡成功**（`game.js:117-128`），
没有换牌也就没有先验。换种子避开后 pins=2。

## 4. 验证结果

### 4.1 门禁
| 门禁 | 结果 |
|---|---|
| `node --test`（**引号 glob，含深层测试**） | **155/155 通过** |
| `npm test`（旧 glob 未加引号，只跑 114 个） | 通过 |
| 契约 | **14/14** |
| L0 模块自检 | **16/16**（含 identify 67/67） |
| 实验声明自检 | **37 条自洽** |
| `check_determinism.mjs` | **12/12 组逐字节一致** |

### 4.2 默认关闭：零行为变化（硬证据）
用 `git worktree` 取改动前版本（`61470ee`）与改动后版本，严格复刻
`check_determinism.mjs` 口径（`setRng(makeSeedRng(seed))` + `CFG[t].mctsBudget=1e9`），
跑 3 局完整对局并序列化全部 history：

```
改动前 md5: 6b9fde5b0fff75f5b78659eaadcb81e7
改动后 md5: 6b9fde5b0fff75f5b78659eaadcb81e7
cmp → 完全一致（0 字节差异）
```

### 4.3 开启后约束确实生效
采样层直接验证（构造真实的已进贡局面，`seat=2`）：

| 配置 | 座位0（holder）含该牌 |
|---|---|
| 开关开 | **30/30（100%）** |
| 开关关 | 15/30（≈50% 随机） |

完整对局验证（第二局、非抗贡、`pins=2`）：

| seed | 关约束（步数/胜者） | 开约束（步数/胜者） | 有差异 |
|---|---|---|---|
| 9100 | 95 / 2 | 92 / 3 | ✅ |
| 9101 | 122 / 3 | 99 / 2 | ✅ |
| 9102 | 89 / 3 | 75 / 3 | ✅ |
| 9103 | 111 / 3 | 105 / 2 | ✅ |
| 9104 | 108 / 2 | 113 / 2 | ✅ |

**5/5 局行为不同** → 开关真的接上了决策路径。

## 5. 重要发现：`npm test` 的测试覆盖漏洞

**`package.json` 的 `"test": "node --test platform/**/*.test.js games/**/*.test.js"` 里
glob 没加引号，被 bash 先展开；bash 默认 `globstar` 关闭，`**` 等价于 `*`**，
所以**深层目录的测试从未被跑过**：

| 从未被 `npm test` 采集的测试文件 |
|---|
| `games/guandan/capabilities/tribute_strategy.test.js` |
| `games/guandan/engines/shared/decision_base.test.js` |
| `games/guandan/engines/shared/mcts_tribute.test.js`（本次新增） |
| `games/guandan/engines/v2/base.test.js` |
| `games/guandan/engines/v2/stage2.test.js` |

加引号后：`node --test "platform/**/*.test.js" "games/**/*.test.js"` → **155 个测试全绿**（原只跑 114）。
> **这是既有缺陷，不是本次引入。** 修复需改 `package.json`，属独立变更，待单独确认。

## 6. 文件清单
| 文件 | 类型 | 说明 |
|---|---|---|
| `games/guandan/engines/shared/mcts.js` | 修改（+123/−2） | 三个新函数 + 两条采样路径接入 |
| `games/guandan/engines/shared/mcts_tribute.test.js` | 修改（新增 4 用例） | S3 开关、约束生效、动态读取 |

> `mcts.js` 不在 `L0_CONTRACT.json` 内（引擎层 P-3），无需更新契约哈希。

## 7. 下一步（S4，待批准）
1. 在 `dsh.experiments.json` 登记 `GD_MCTS_TRIBUTE_PINS`（按 §11.1 准入四条）；
2. `tier4 / v2 / 400 对` 配对镜像 A/B，跑前锁定门槛：
   正向 = ≥53% 且 CI 下界 >50%；负向 = ≤47% 且 CI 上界 <50%；其余 inconclusive；
3. 空对照（两组都 `'0'`）必须 ≈50%；
4. 按结果走 §11.2 生命周期（正向评估推广 / 否则三清理退役）。
