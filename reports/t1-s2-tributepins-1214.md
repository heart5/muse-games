# T1-S2 执行报告 · 进贡先验 `tributePins()` 纯函数（2026-12-14）

> 定位：T1（进贡先验约束采样）的 **S2 阶段**——只写纯函数 + 单测，**不接采样路径**。
> 上游：`reports/t1-tribute-pins-feasibility-1214.md` §4.2 算法草案。
> 结论：**已完成，零行为变化（逐字节证据见 §4）。**

---

## 1. 本步做了什么

| 项 | 内容 |
|---|---|
| 新增函数 | `tributePins(game)` → `[{cardId, holder}]`，位于 `engines/shared/mcts.js` |
| 新增测试 | `engines/shared/mcts_tribute.test.js`，**9 个用例** |
| 改动行数 | `mcts.js` +33 行（纯新增，无删改） |
| 是否接采样 | **否**——`sampleWorld` 完全未改（那是 S3） |
| 是否改默认行为 | **否**——无任何调用方，函数只是"存在" |

## 2. 函数语义

从 `game.tributeLog` 提取**规则强制的确定换牌**：
- 进贡/还贡在 `game.js:160-176` 是**直接修改 `game.hands` 并落 log**，`card` 含完整 id；
- 所以「那张牌现在在 holder 手里」是**已知事实**，不是推断；
- 均匀随机采样会生成「该牌不在 holder 手上」的**不可能世界**，MCTS 在假世界算平均收益 → 判断偏。

## 3. 防御性设计（这些都在单测里锁死）

| 场景 | 处理 | 理由 |
|---|---|---|
| `game` 为 `null` / `undefined` / 无 `tributeLog` | 返回 `[]` | 安全降级，不崩 |
| 抗贡成功（`type='anti_tribute'`，无 `card`） | 跳过 | 没有换牌就没有先验，符合规则 |
| 该牌已在 `history` 的 `play` 里 | 丢弃该 pin | 日志与局面不同步（历史局/异常恢复）时防冲突 |
| 同一张牌重复登记 | 只保留首次 | 去重 |
| 座位越界（`>3` / `<0` / 非整数） | 跳过 | 防脏数据 |
| 未知 `type` | 跳过 | 只认 `tribute` / `return` |
| 是否修改入参 | **不修改**（单测用 `JSON.stringify` 快照比对） | 纯函数契约 |

## 4. 零行为变化验证（铁律级证据）

### 4.1 门禁
| 门禁 | 结果 |
|---|---|
| `npm test` | **114/114 通过** |
| 契约 | **14/14** |
| L0 模块自检 | **16/16**（含 identify 67/67） |
| 实验声明自检 | **37 条自洽** |
| `check_determinism.mjs` | **12/12 组逐字节一致** |
| `check_determinism.mjs --groups 6` | 6/6 一致 |

### 4.2 改动前后对局逐字节对照（更硬的证据）
用 `git worktree` 取出改动前版本（`61470ee`）与改动后版本，**严格复刻
`tools/check_determinism.mjs` 的口径**（`setRng(makeSeedRng(seed))` +
`CFG[t].mctsBudget = 1e9` + `decideWith('v1', ...)`），跑 3 局完整对局并序列化全部 history：

```
改动前 md5: 6b9fde5b0fff75f5b78659eaadcb81e7
改动后 md5: 6b9fde5b0fff75f5b78659eaadcb81e7
cmp → 完全一致（0 字节差异）
```

**两次踩坑记录（值得留档）**：
1. 第一版追踪脚本**没调 `setRng()`** → 同版本两次结果都不同。原因：MCTS 走
   `foundation/rng.js` 的**模块级全局单例**，`createGame` 里的 seed rng 只管发牌，
   决策路径的随机数来自全局单例，必须显式注入。
2. 第二版**漏了 `CFG[t].mctsBudget = 1e9`** → 时间预算参与决策，结果随机器负载漂移。
> **教训**：自己写的对照脚本，必须先证明"同版本跑两次一致"，再去比两个版本。
> 否则测到的差异可能是脚本噪声，不是代码差异。

## 5. 与 S3 的边界（本步刻意不做）

| 事项 | 状态 |
|---|---|
| `sampleWorld` 接收 `opts.tributePins` 并钉牌 | **S3**，未做 |
| 开关 `GD_MCTS_TRIBUTE_PINS`（默认 `'0'`） | **S3**，未做 |
| 走 `validateWorld` 校验 + 失败回落均匀采样 | **S3**，未做 |
| 空对照 ≈50% 验证 | **S3**，未做 |

本步只交付「事实提取」这一层，**任何引擎当前都不会调用它**，所以行为零变化是结构性的。

## 6. 文件清单
| 文件 | 类型 | 说明 |
|---|---|---|
| `games/guandan/engines/shared/mcts.js` | 修改（+33 行） | 新增 `tributePins()` |
| `games/guandan/engines/shared/mcts_tribute.test.js` | 新增 | 9 个单测用例 |

> `mcts.js` 不在 `L0_CONTRACT.json` 内（引擎层 P-3），无需更新契约哈希。

## 7. 下一步（S3，待批准）
1. `sampleWorld` 增加 `opts.tributePins` 通路：先钉牌，再对剩余池随机分配；
2. 新增开关 `GD_MCTS_TRIBUTE_PINS`（默认 `'0'`，**逐决策动态读** process.env，
   满足治理 §11.1(c)）；
3. 每个采样世界走 `validateWorld` 校验，失败**回落均匀采样**；
4. 空对照（两组都设 `'0'`）验证胜率 ≈50%；
5. 再做 `tier4 / v2 / 400 对` A/B（S4）。
