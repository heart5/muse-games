# L1 信念层重构收尾（2026-12-15 晚）

> 承接会话3（l1belief）。只改信念/决策/搜索三文件 + 契约中 belief.js 一条哈希 + 新测试。P-1 核心行为改动，**强度 A/B 尚未跑，见第五节门槛**。未提交。

## 一、核心成果：守恒不变式达成

「每家粒子张数 == 该家真实剩余手牌张数」：

| 指标 | 修前 | 修后 |
|---|---|---|
| 守恒违反（12 局全步进 1642 次核对） | 927,832 | **0** |
| 最大单粒子偏差 | 21 张 | **0** |
| beliefWorld null 率 | 0.5%（前轮口径 63–69%） | **0%** |
| 成功世界座位条目张数错 | 10,150/10,980（92.4%） | **0/11,040** |

主控独立探针（本地 4 人局 6 手、1200 次核对）：**0 违反**。

## 二、逐条修法

- **守恒破坏（核心）**：`updateBelief` 原 owner 分支 + ①b 把一手牌从最多 4 家粒子各扣一遍。根因：粒子由 `splitPool` 无放回切分、各家互斥——别人出的牌只在出牌方粒子里。修法：只扣出牌方自己的粒子；owner 出牌/pass 不动粒子；冲突粒子降权 + `repairCount` 对齐扣后张数；⑤ 收尾 `repairCountTo` 兜底。
- **首调重复扣牌**：`v1/decision.js:50` `seq = max(0, hist.length-1)` → `seq = hist.length`（createBelief 已按当前手牌建池，只处理创建后新动作）。
- **pass 软似然错牌面**：改用历史条目自带 `prevInfo/infoAtPass`，否则向前回放最近一手 play 的 info（未改 game.js）。
- **poolCnt 陈旧**：出牌时 `belief.poolCnt[b] -= need[b]`（owner 出牌池外，不变）。
- **死粒子兜底重复计数**：`size = totalOf + cardsLeft` → `size = totalOf`。
- **降级不可观测**：新增 `BELIEF_STATS{totalSamples,nullSamples,fallbacks,degradedFlags,stalePool}` + `resetBeliefStats()` + `getBeliefNullRate()`；`sampleWorld` 回退计数、decision 异常计数。降级行为本身不变。

## 三、契约同步

`games/guandan/L0_CONTRACT.json` 仅 belief.js 一条：sha256 `b8a7baeb…946d673` → `f7982823…347f12d67`，note 更新。其余 13 条未动（identify/game/tribute 三条是会话2预存改动）。

## 四、验收

- `node --test games/guandan/*.test.js` 123/123；`npm test` 192/192，fail 0；check_contract 14/14；check_l0_modules 16/16；check_experiments 账本自洽。
- 新增 `l1belief.test.js` 11 条回归（先失败复现后修）。
- 改动文件：`foundation/belief.js`、`engines/v1/decision.js`、`engines/shared/mcts.js`、`L0_CONTRACT.json`、`l1belief.test.js`（新增）。未碰 L0 其他文件/平台/前端/治理，未提交，未碰生产。

## 五、强度 A/B 验收：**通过（中性，可上线）**

P-1 核心行为改动必须过 A/B 红线。已用 `git worktree` 检出修前 HEAD `42efa8d` 作对照，本机进程跑配对镜像（未碰集群/生产/远程主机），结论：

| 检验 | 结果 | 判定 |
|---|---|---|
| 修后 tier3_vs_tier5（400 对镜像） | 186:214 = **46.5%**，CI[41.7,51.4]，err=0 | 落在权威基线 45.7%±5 带内 → PASS |
| 修后 vs 修前直接对打（120 对镜像） | 63:57 = **52.5%**，CI[43.6,61.2]，p=0.44 | CI 跨 50% → 中性 |
| 同种子逐局翻转 | 胜者翻转 62.5%、步数变化 99.2% | 改动确实改变博弈轨迹（预期内） |
| 确定性 | `check_determinism` 12/12 逐字节一致 | 保持 |

**结论：中性、不显著变弱、无回退必要，可上线。** 证据在 `/tmp/gd-*.json`（临时，重启即失）。详见对话 2026-12-15 A/B 验收报告。

（原门槛要求：≥400 对、基线 ±5、显著负向则回退——均已满足。）

## 六、遗留（下一会话）

- `foundation/endgame.js:39` `handKey` 忽略花色（含万能牌时 memo 给错手数）——本会话边界外。
- `mcts.js` 时间预算 `Date.now()` 破坏确定性；`evalPass` 与 `mctsRank` rng 种子不同——本会话边界外。
