# 信念 ESS 阈值复验（belief-ess · 2026-12-14）

> D 阶段「新增积木」最后一项可立项实验：把残局信念粒子滤波的重采样闸门 ESS 阈值参数化，验证「提高阈值（更频繁 refresh 粒子）是否改善残局棋力」。
> 唯一权威：`dsh.experiments.json` 的 `belief-ess` 条目；本文是报告与结论落纸处。

## §0 结论

**中性 / inconclusive → 按预注册判据退役，默认保持 0.25。** tier5/v1 集群 400 对镜像（800 局，7 节点，704.3s，err=0）：ESS=0.5 开启方 **51.4%（411:389）**，95%CI[47.91%,54.84%] 跨 50%，未命中正向（p≥53% 且 CI 下界>50）也未命中负向（p≤47% 且 CI 上界<50）。放宽/收紧残局信念重采样闸门均无可见棋力收益；提高阈值不是 D 阶段的有效积木。已按 §11.2 三清理：信念代码逐字节还原、契约哈希不变、账本 retired、配置移出 activeFlags。

## §1 背景与现状

- `games/guandan/foundation/belief.js`（P-1，在 14 项契约内）：每家 200 粒子，用观测到的出牌行为筛权重。
- `MIN_ESS = 0.25`（:23）写死；`updateBelief`（:313）在 `ess < 粒子数 × MIN_ESS` 时重采样。
- 信念只被 v1 引擎使用（`engines/v1/decision.js:9`），且只在 **tier5**（大师，`capabilities.js:16` `belief:true`）启用；残局手牌 ≤14 才切到信念世界采样（:155-161）。
- 历史前科：全程启用信念采样曾让 tier5 vs tier3 从 67.5% 掉到 45%（`decision.js:152` 注释），故只在残局启用。本实验只改重采样灵敏度，不改启用范围。

## §2 范围与红线

- 只改 `belief.js` 一个阈值开关；不碰粒子数、衰减系数、世界采样逻辑。
- P-1 事前声明 + 备份（`.bak-belief-ess-20261214-025320`）；默认路径逐字节等价；生产不设 env。
- 不改共享集群白名单（照前例：active flag 由 `dsh.cluster.json` 生成器并入 env 透传）。

## §3 §11.1 准入登记

| 项 | 值 |
|---|---|
| 开关全名 | `GD_BELIEF_ESS` |
| 默认值 | 未设 → 0.25（改动前逐字节一致） |
| 归属模块 | `games/guandan/foundation/belief.js`（P-1，v1 tier5 残局信念） |
| 实验目的 | 提高 ESS 阈值（0.25→0.5）= 更频繁重采样粒子，验证是否改善残局世界采样精度与胜率 |
| 读取时机 | 逐决策动态读（`updateBelief` 内 `process.env.GD_BELIEF_ESS`），非常量缓存 |
| 配对 | mirror-seed，engine=v1，tier=5 |

**默认零变化验证**（`/tmp/belief-ess-trace.mjs`，2 seeds × 2 tier-sets，tier5 参与）：
- 改前基线 SHA256：`5ca91f1ac111ad5c814caf9927167eff7d09452933290131743e16e8535d6f69`（362 行）
- 改后默认 SHA256：`5ca91f1ac111ad5c814caf9927167eff7d09452933290131743e16e8535d6f69`（362 行，逐字节相同 ✅）
- env=0.5 SHA256：`3a891a20fb1f92e677a5f29eff1fd11de3738d3ac5625f497bdbcf1b0ac766d3`（369 行，开关有活性 ✅）

## §4 预注册判据（三段式）

- 正向：p ≥ 53% 且 95%CI 下界 > 50% → 保留，考虑设新默认
- 负向：p ≤ 47% 且 95%CI 上界 < 50% → 退役（改回 0.25，删开关，更契约哈希）
- 其余：中性 → 退役，默认保持 0.25
- CI = p ± 1.96·√(p(1−p)/n)；p = ON(0.5) 方胜率

## §5 集群 A/B 结果

| 项 | 值 |
|---|---|
| 规格 | `belief-ess`，400 对镜像 = 800 局，mirror-seed |
| 引擎 / 档位 | v1 / tier5（belief 唯一启用档） |
| 开关 | `GD_BELIEF_ESS`：ON=0.5，OFF=0（代码 `Number('0')||0.25` 回退到默认 0.25） |
| 节点 / 代码 | 7 节点（本机proot/WSL(i7)/Pixel6Pro/恒创云HCX/腾讯云Win/腾讯云TC/P50Pro），代码 hash `c9abb48e17a7` |
| 时长 / 错误 | 704.3s，err=0 |
| ON 胜率 | **51.4%（411:389）**，95%CI[47.91%,54.84%] |
| 判据 | 中性/inconclusive（CI 跨 50%，两向均未命中） |

**工具可信度**：
- 空对照（bothOld，两侧同默认）：N=80 偶座胜 38:42 = 47.5%，tol=0.08 → 通过（工具无系统偏置）。
- 归属探针：N=10 双向 100%（ON恒偶→偶座写 ON 461 条、ON恒奇→奇座写 ON 550 条，零错座）。
- 互补和：N=10 为 90%（70%+20%），低于 band 92%——与 EG2 同类现象：强效应下两臂均偏离 50%，`rateA+rateB≠1`，非工具失效；探针与空对照已锚定工具无偏。
- 40 对自检（WSL 单进程，`~/dshcluster/c9abb48e17a7`）：互补和 92.5%（ON恒偶 55.0%=22:18、ON恒奇 37.5%=15:25）落在 band 0.08 内，归属探针双向 100%（1981/2074 条零错座）→ **SELFCHECK ✅ 通过**。N=10 的 90% 是同一效应在小样本上的抖动，N=40 收敛回 band。

## §6 §11.2 收口

| 清理项 | 动作 |
|---|---|
| 代码分支 | `belief.js` 逐字节回退至备份 `b8a7baeb83259d0666d8923f0a37723f855c7d0c29bc3835cacdca415946d673`，`process.env.GD_BELIEF_ESS` 分支随回退消失 |
| 契约哈希 | P-1 `belief.js` 哈希还原为 `b8a7baeb…`（实验期曾临时改为 `2bafbc39…`），14 项契约不变 |
| 账本 | `belief-ess` → status=retired、category=active-research（中性退役沿用 eg-max4/style-rollout 口径）、conclusion/result/evidence 全字段 |
| 配置 | 重生成 `dsh.cluster.json`：belief-ess 移出 active、进 retired，`GD_BELIEF_ESS` 移出 activeFlags、进 retiredFlags |
| 默认路径 | 未设 env 恒 0.25，生产行为逐字节不变；生产未重启、env 未设 |

**D 阶段状态**：硬规则阈值（中性 49.6% 退役）、EG2 对抗解（负向 38.8% 退役）、信念 ESS 阈值（中性 51.4% 退役）——三项可立项积木全部收口。价值模型禁止复活；候选排序器本机 pairwise 无信号、属大项目，不在本轮范围。
