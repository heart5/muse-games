# v2 MCTS 让权口径切换 A/B —— 判负退役收口（2026-12-14）

> 结论先行：**判负、不启用、退役**。v2 的 MCTS 搜索内部让权维持 v1 口径
> （`shouldYield: shouldYieldToPartner`）。本次 A/B 对生产代码的净改动为 0。

## 1. 背景与边界

- 上一步已完成 v2 档位表解耦（`engines/v2/cfg.js`），改 v2 档位不再影响 v1（纯重构）。
- 遗留语义点：`engines/v2/base.js:191` 注入 MCTS 的 `policy.shouldYield` 仍指 v1 口径
  `shouldYieldToPartner`；v2 自有 `shouldYieldToPartnerV2` 已在评分路径 `:106` 使用，
  唯独 MCTS 搜索内部未用。切到 V2 口径属行为变更，按纪律单独立项 A/B。
- 边界：只动 `engines/v2/base.js` 一处注入点 + 账本登记；不碰 `shared/decision_base.js`、
  `engines/v1/*`、`foundation/*`、`mcts.js`。

## 2. 两个让权函数的语义差异（动手前已核实）

| 维度 | v1 `shouldYieldToPartner` | v2 `shouldYieldToPartnerV2` |
|---|---|---|
| 队友领出时 | `playsBomb` IIFE 恒 truthy（默认 `GD_FIX_YIELD_BOMB=0`）⇒ 一律 pass | 按真实牌型判断：仅真炸弹压队友才 pass |
| 对手临门（≤2 张） | 必须拦（P1 例外） | 必须拦（`oppMin<=2` 早退） |
| 队友快走完（≤5 张） | 让 | 让（队友领先且安全） |

**核心差异只在队友领出：v1 无条件让权，v2 只在真炸弹时让权。**

历史警示（决定性）：账本 `fix-yield-bomb` 已证——修复同类 playsBomb bug 后
tier4 胜率 **46.1%（369:431，p=0.028，CI[0.427,0.496]）显著变弱**，保留默认 0 不启用。
根因是"队友领出永远 pass"在 MCTS 顶层硬规则里实现了强让权配合，反而是有益的。
即：**切 V2 口径语义上等同把 `GD_FIX_YIELD_BOMB` 从 0 拨到 1**，该方向在 v1 已判负。

## 3. 执行过程（第 0~4 步，独立会话完成）

| 步骤 | 结果 |
|---|---|
| 0. flag 确认 | `GD_V2_YIELD_V2` 未占用；读账本格式与 `ab_collide` 用法 |
| 1. 基线 | HEAD `2dc5f4efaa9005aebfc1389db0101389113c559f`；`/tmp/v2-yield-baseline.mjs` 固定 seed + 4 组低档全对局 + 6 个 tier4/5 MCTS 单步，digest `b823ae2349ca197877d2640793c79fe7eb2eb064fd4bd3864a43020ac6e4e9a3`（改前连跑两次一致） |
| 2. 方案 X 门控 | `policy.shouldYield = GD_V2_YIELD_V2==='1' ? V2 : v1`；账本新增 `v2-yield-v2`（active）；flag 入 `AUTHORITATIVE_FLAGS`；`check_experiments` 37 条自洽 |
| 3. 默认等价 + 门禁 | flag 未设 digest 与基线逐字节一致；determinism 12/12、npm test 16/16、contract 14/14 全绿；差异探针证实 flag=1 真实改变让权判定（非死开关） |
| 4. 前置信号 | **本机不可行**：tier4 v2 单决策≈6.2s（25 worlds），120 局镜像需数小时；900s 安全超时（按 PID 杀进程组、零孤儿）后终止，8 局校准同样超时；未取得胜率/CI |

第 4 步未拿数，因此**不依据本次前置信号判负**；判负依据的是历史同类定论（§2）
与治理层收尾判断。未擅自上集群，未启用降本参数 `GD_V2_WORLDS=5`（会改变实验条件）。

## 4. lead 决策

用户拍板：**判负退役并删 flag**（不上集群）。理由链：

1. 历史同类 `fix-yield-bomb` 已就同一语义方向给出显著负向定论（p=0.028）。
2. 本次 V2 口径 = 该负向方向（差异探针证实）。
3. 前置信号本机不可行，重跑历史已判负方向纯属烧算力。
4. 治理收尾笔记已判定"ABCD 到收益天花板、停止搜刮式小步 A/B"。

`check_experiments` 规则要求 retired 项在生产源码不得留 `process.env[flag]` 分支，
故"判负"与"留门控"二选一；按先例（EG2 判负即删 flag 分支）选择**删门控、回退代码**。

## 5. 收口动作（三清理）

| 项 | 动作 |
|---|---|
| 代码 | `engines/v2/base.js` 去掉 `GD_V2_YIELD_V2` 门控，`policy.shouldYield` 恢复为 `shouldYieldToPartner`；**本次 A/B 净改动 0**（policy 行与改前逐字节一致）；仅注释更新为判负结论 |
| 账本 | `v2-yield-v2` → `status=retired`、`category=negative-retained`、`retiredAt`、补 `cleanup`/`evidence`（history/probe/preSignal/verdict） |
| 权威清单 | `tools/check_experiments.mjs` 的 `AUTHORITATIVE_FLAGS` 移除 `GD_V2_YIELD_V2` |
| 文档 | 本报告；治理文档索引新增一行、P-3 遗留项标注由"待 A/B"改判负结论 |

> 注：`base.js` 相对 HEAD 仍有 `./cfg.js` import 拆分等 7+/3- 差异，那是**上一会话
> v2-cfg 解耦**的改动，非本次 A/B 引入，不在本次回退范围。

## 6. 验证

- 生产源码中 `GD_V2_YIELD_V2` 引用数：**0**（仅账本 retired 归档中保留字符串）。
- 默认 digest `b823ae23…e4e9a3` 与基线逐字节一致（门控期 flag 未设时验证）。
- 门禁：`check_experiments`（report 落盘后 37 条自洽）、`determinism` 12/12、
  `npm test` 16/16、`contract` 14/14。

## 7. 遗留项结论

`v2/base.js:191` 的 shouldYield 语义残留**不是 bug，是有益配合**：v2 的 MCTS 让权
保持 v1 口径已由历史负向实验与本次判负确认。治理文档 P-3 清单该遗留项由
"待独立 A/B"更新为"已 A/B 判负、维持 v1 口径、不再追"。

## 8. 纪律核对

- [x] 默认逐字节等价（门控期 flag 未设哈希一致；收口后代码回退）
- [x] 不碰 v1 / shared / foundation / mcts.js
- [x] 一个 flag 一个变量；一次一个变更（实现与收口分两次、做后验证）
- [x] 未擅自上集群；前置信号不可行即停下报告、由 lead 决策
- [x] 未 commit、未部署、未重启服务

V2_YIELD_SWITCH_DONE
