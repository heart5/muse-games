# L1 交接卡（新会话开工必读）

> 本文件只放**事实与命令**，不放叙事。新会话先读这里，再从任务指令开始做。
> L0 已收官：dev/prod 双端代码一致，契约 14/14、模块自检 16/16、identify 67/67、单测 274/274、
> 账本 45 条（权威 40 flag）、端到端 23/23。
> 基线口径（2026-12-15 修正）：40 局现在只做冒烟、不做门禁断言（`tools/baseline.mjs` 局数门槛已改为 ≥120）；
> ≥120 局才按权威 45.7%±5 断言。1215-1216 全层修复与 v3 阶段2 历史喂入已部署；当前 HEAD 与三轴现状见 §7。

## 0. 位置与身份

```bash
cd /root/workspace/MUSE/guandan/muse-games    # 开发库
```
- 生产库在 HCX：`/data/work/muse-games`（main 分支纯 git checkout），端口 7001；测试实例 `/data/work/muse-games-test`，端口 7002。
- **三点 Git 一致性（2026-12-21 重建）**：本地开发库（权威）→ GitHub `heart5/muse-games`（枢纽+备份）→ HCX 双 git clone（生产/测试）。升级统一 `git fetch && git reset --hard origin/main`，**禁止 scp/rsync/tar 直传**（§3 的成对提交与 tar 同步法已废弃）。
- **muse.db 有每日备份**（2026-12-21 起）：HCX cron `0 4 * * *` 跑 `/data/sbase/muse_db_backup.sh`（VACUUM INTO，保留 21 份 → `/data/backups/muse/`）。12-21 凌晨系统三连重启曾致 data/ 重建为空库且无备份可救，全部账号/对局丢失——此坑不可再犯。

## 1. 三条日常门禁

```bash
node tools/check_contract.mjs        # 契约（现 14 项，改动契约内文件后必须更新 sha256）
node tools/check_l0_modules.mjs      # L0 模块自检 16/16（含 identify 67/67）
node tools/check_determinism.mjs     # 确定性自检 12/12（同 seed 连跑两次逐字节一致）
node tools/baseline.mjs --games 40   # 冒烟（<120 局只冒烟、不断言）；门禁断言需 ≥120 局，口径权威 45.7% ±5
node tools/check_experiments.mjs     # 实验账本 45 条 / 权威清单 40 flag（治理 39 + EG_MAX4），新增旗必须登记
node --test                          # 单测 274/274
```

**引擎解耦重构（2026-12-10）**：契约只锁基础设施 14 项（原底座 10 + foundation 新增 4）；
引擎文件（`engines/v1/*`、`engines/v2.js`、`engines/v2/*`）已从契约移出，改动引擎走引擎自有 A/B 门禁。

**工具名更正（2026-12-07 L3 清理）**：旧文档/报告里提到的
`tools/arena.mjs`、`tools/tier_arena.mjs`、`tools/_verify_det.mjs` 在 R0–R5 重构中已删除，
现分别由 `tools/arena_core.mjs`、`tools/cluster.mjs`、`tools/check_determinism.mjs` 取代。
照旧名字跑会报文件不存在——不是环境坏了，见 `../reports/game-platform-and-delivery.md` §2.6。

**铁律 11 升级（2026-12-06）**：任何基线出数必须**同时**附「确定性自检通过」证据。
只报胜率不报确定性 = 不完整交付。规则来源见治理文档第八节。
基线口径：`mctsBudget=1e9` + 配对镜像 + 归属自检。权威值 45.7%±5（窗口未放松）；
40 局仅冒烟不断言（历史参考值 47.5%），≥120 局才做门禁断言（历史参考值 44.2%）。

### 验证分工（总控 2026-12-06 拍板，勿再双端重算）

R0 后两端 hash/tree 逐字节一致，L1-1 又剔除了「机器忙闲」这个隐式决策输入 →
同 seed + 同代码 = 必然同结果。**在 prod 重跑 40/120 局、check_style_axes、集群跑分 = 纯烧 CPU，信息量为零。**

- **dev 全跑（唯一计算场）**：上面三条门禁 + 专项自检 + 集群跑分。
- **prod 只做落地核对（秒级，必须做）**：
  1. `git rev-parse HEAD` 与 dev 一致；
  2. 契约 14/14 + 模块 16/16 + identify 67/67（秒级静态，不跑对局）；
  3. **核对决定行为的 env**（`GD_V2_COMPO`/`GD_V2_ROLE`/`GD_V2_MLBEL`/`GD_MCTS_TIME_BUDGET`/`GD_EG_NODE_BUDGET`）——
     代码相同但 env 不同照样行为分叉，这才是真差异点，查 env 不查对局；
  4. 重启后 `ps -eo pid,lstart,args` 确认进程启动时间晚于提交时间；
  5. `/api/health` 两端正常。
- **唯一可以在 prod 碰数据的场景**：取真实对局样本做分析（如 L1-4 错牌校准）——
  也是拉脱敏快照到 dev 分析，不在生产上跑计算。

## 2. 集群跑分（2026-12-08 已切到公用件 dsh-cluster）

调度器已由本项目 `tools/cluster.mjs` 切到公用件 `/root/workspace/dsh-cluster/`（跨项目复用，
240 局 v1/v2 双验证逐位一致，快约 15%）。业务代码 `worker.mjs`/`arena_core.mjs` 零改动。

```bash
DSH=/root/workspace/dsh-cluster/bin/cluster.mjs
DSH_CLUSTER_LAN=0 node $DSH --root /root/workspace/MUSE/guandan/muse-games --probe
DSH_CLUSTER_LAN=0 node $DSH --root /root/workspace/MUSE/guandan/muse-games \
  --task bench --games 120 --tiers 3,5 --engine v1
DSH_CLUSTER_LAN=0 node $DSH --root /root/workspace/MUSE/guandan/muse-games \
  --task bench --games 480 --tiers 3,5 --engine v2
# 便捷入口（baseline 自动选新包）：node tools/baseline.mjs --games 480 --json
# 回退老包：node tools/baseline.mjs --games 480 --cluster-bin legacy
```

节点清单以 `dsh-cluster/config/nodes.json` 为准（当前：本机proot / Pixel6Pro / WSL(i7) /
恒创云HCX / P50Pro / 腾讯云TC）；LAN/跳板、自机检测、env 透传也都在该配置里。
- **不在 192.168.60.x 网段时必须 `DSH_CLUSTER_LAN=0`**（Pixel6Pro LAN 直连不通，走跳板）。
- **HCX 自机检测**：按 `hostname` 自动跳过远端 HCX，避免写同一 `~/dshcluster/<hash>` 竞态，勿手动改。
- **节点失败不补局**：掉线节点的份额直接丢弃，**不会重分配**。所以门禁必须看 JSON 里的
  `games` 字段是否等于请求局数；不足就重跑（曾出过 480 请求只产出 94 局）。
- 每次跑完按 `docs/cluster-usage.jsonl` 记账（时间/用途/局数/节点/耗时/结果/hash）。
- 收益：120 局约 1~5 分钟（视在线节点数），集群并行显著快于单机。

**遗留文件**：`tools/cluster.mjs` 保留作回退路径（头部已标 deprecated），勿删。
归档文档 `docs/archive/*.md` 中的 `cluster.mjs` 是历史快照，保持原样。

## 3. 双端同步（2026-12-21 起走 GitHub，旧法已废弃）

**现行唯一同步方式：git push / fetch。**

```bash
# 本地开发库
git push origin main
# HCX 生产与测试（各自独立 clone）
ssh hcxbaiyefeng 'cd /data/work/muse-games && git fetch origin && git reset --hard origin/main'
ssh hcxbaiyefeng 'cd /data/work/muse-games-test && git fetch origin && git reset --hard origin/main'
```

- **禁止** scp / rsync / tar 直传（会把未提交改动带进生产树，2026-12-17 前的教训）。
- 旧 §3 的「SSH tar 同步 + commit-tree 成对提交」已废弃（2026-12-21 三点 git 体系确立，历史背景见 ops `host-hcx.md` 变更记录）。
- 生产目录 `deploy.sh` 是早期残留脚本（写死已不存在的路径），**不可用**，以 git reset 为准。

## 4. 部署到生产并生效

```bash
# 1) 查未完成对局（铁律 6，必须为 0 才可重启）
ssh hcxbaiyefeng 'cd /data/work/muse-games && node --input-type=module -e "import{DatabaseSync}from \"node:sqlite\";const d=new DatabaseSync(\"data/muse.db\",{readOnly:true});console.log(d.prepare(\"select count(*) n from matches where ended_at is null\").get().n)"'
# 2) git reset --hard origin/main（见 §3）
# 3) 依赖有变时装依赖（PATH 需带 node24）
ssh hcxbaiyefeng 'export PATH=/data/sbase/opt/node24/bin:$PATH && cd /data/work/muse-games && npm install --no-audit --no-fund'
# 4) 重启
ssh hcxbaiyefeng 'sudo systemctl restart muse-games'
# 5) 验证（7002 测试实例同理，端口换 7002、目录换 muse-games-test）
ssh hcxbaiyefeng 'systemctl is-active muse-games && curl -s http://127.0.0.1:7001/api/health'
```

## 5. 确定性红线（L1-1 会话踩出来的，必读）

**决策路径禁止读墙上时钟（`Date.now()`）——机器忙闲是隐式决策输入，破坏确定性。**
L1-1 会话实测：同 seed 连跑两次 12/12 局结果不同（胜负都翻），根因是三处时钟闸门：

| 文件 | 原问题 | 修法（已在这会话的未提交改动里） |
|---|---|---|
| `endgame.js` | `DEADLINE_MS=50` 按 `Date.now()` 卡残局求解超时 | 改固定**节点预算** `NODE_BUDGET=6000`（`GD_EG_NODE_BUDGET` 可覆盖）；超限走原 `null` 回退路径 |
| `belief.js` | ESS 重采样带「本轮 <5ms」时钟闸门 | 去掉时间闸门，只留 `ess < particles*MIN_ESS` 判据 |
| `ai_mcts.js` | `mctsBudget` 时间预算让同 seed 随负载漂移 | `resolveBudgetMs(v)`：默认 `Infinity`（固定世界数），仅 `GD_MCTS_TIME_BUDGET=1` 时恢复旧行为 |

- 纯 `out.ms = Date.now()-t0` 之类**只记统计不影响决策**的读时钟可以保留。
- 自检 `tools/check_determinism.mjs` 验证「同 seed 连跑两次结果一致」；跑得很慢（分钟级），别当快速门禁。
- **验证脚本的坑**：`game` 对象含闭包/RNG 函数，**不能 `structuredClone`**（DataCloneError）。要比较两条路径，用「同 seed + 同动作序列重建两份局」或「同一局对象交错调用」，别直接深拷贝。
- 全局探针（`ai_mcts.js` 的 `IS_STATS`、`belief` 跨局状态）随局推进单调增长：对局级比较必须两条独立对局走同一条探针轨迹，不要在中间插决策级比较。

## 6. 红线（违反要回滚）

- 生产 `data/muse.db` **绝不修改、绝不入库**（`.gitignore` 有 `data/`）。
- 改 `public/` 下 js/css 后，部署前必须 `tools/bump-assets.sh`（否则浏览器缓存旧版）。
- P-1 文件（`ai_mcts.js` / `ai.js` / `belief.js` / `endgame.js`）改动须**事前声明**+备份+验证。
- 禁内联牌力字面量（铁律 12）：一律 `import { power, powerOf, cardValue } from '.../evaluation.js'`。
- 已删文件禁止复活：`engines/v3net.js`、`tools/arena.mjs`、`tools/tier_arena.mjs`、`tools/legacy/ai_legacy.js`（仅存于 tag `legacy/pre-genesis`）。

## 7. 三轴现状（L1 要动的部分）

**快照口径（2026-12-21）**：生产已追平 `122ea84`（12-20 HEAD；12-18 熔断器 `ee1ad5e` + 其后 84 提交全部上线）；
前端资源 `?v=1797756874000`；契约 14/14、L0 模块 16/16、单测 274/274（生产实测）、账本 46 条（权威 41 flag）、
确定性 12/12，公网 health ok。现状只在本节与 `guanlan-03-axes.md` 维护，别处只写指向。

| 轴 | 位置 | 现状 |
|---|---|---|
| 智力 strength | `ai.js` CFG 五档 | ✅ tier1-5 已生效，五档能力矩阵以 `capabilities.js` 为准（1-3 档启发式 / 4-5 档 IS-MCTS+信念+残局求解） |
| 引擎 engine | `engines/index.js` registry | ✅ v1 磐石（可选，原默认）；v2 谋定（实验，profile 注入已独立）；v3 潜渊（**阶段2 后对 v1 92.3% / 对 v2 90.5%：`GD_V3_HISTORY` 默认开，历史喂入；空历史基线 44.8% 见 `reports/v3-ab-final-1215.md`，结论见 `reports/v3-stage2-ab-result-1216.md` / `v3-stage2-ab-vs-v2-1216.md`**） |
| 风格 style | `capabilities.js` STYLE_PRESETS | ✅ 通道全线打通（内核→决策→平台→前端）；**conservative 已填值**（`{bombFloor:0.8, noise:0.16}`，362+382=744 条真人样本交叉复证，L1-4；详见 `guanlan-03-axes.md` §3.2）；balanced 恒等 `{}`；aggressive 空占位（禁止猜值）→ 线上 conservative 与另外两者不同 |

**近期改动（1215-1216，均已部署；细节回 `reports/` 原报告）**：
L0 牌型硬错修复；L1 信念层守恒重构（守恒违反归零，A/B 46.5% 中性可上线，`reports/l1-belief-refactor-1215.md`）；
L2 权限/生命周期、L3 注入防护、安全纵深（服务端白名单 + CSP + userId）；
endgame 花色 flag（`GD_ENDGAME_SUIT_KEY`）；MCTS 两个 P1（`GD_MCTS_PASS_SAME_WORLD` / `GD_MCTS_FIXED_BUDGET`，默认关，
集群 400 对中性未启用）+ 性格参数上移 v1/v2 profile（方案 A，默认逐字节等价，集群 120 对冒烟 45.0% 与基线一致，
`reports/mcts-planA-closeout-1216.md`）。以上为快照摘要，结论以单一来源与报告为准。
**v3 阶段2（2026-12-16，已部署 `2de4d10`）**：`GD_V3_HISTORY` 默认开——`game.history`/`played`/`lastPlayer`/
`passes`/`finished` 经 `tools/gd_decide_server.py` 透传到 HCX `guandan-rl` 的 Rust `set_view`（新增 5 可选参数），
集群 400 对 v3@v1 = 92.3%（369:31，err=0）；`=0` 显式关闭可复现空历史。新增集群任务 `v3ab`（`dsh.cluster.json`）。
详见 `reports/v3-stage2-history-1216.md` / `reports/v3-stage2-ab-result-1216.md`。

**下一步（2026-12-17，与 `guanlan-03-axes.md` §六 同步）**：
1. 引擎轴：**profile 旋钮线已判边际收益耗尽**（blockOppLeftMax 1/2/5 各 400 对 tier4 全中性，
   `reports/v1-profile-sweep-1216.md`）；剩余提升空间转向 v3 纳管 B 类（B2 风格进 RL /
   B3 L0 候选复评 / B4 超时阈值，均需单独立项 + ≥400 对 A/B）。
2. 风格轴：aggressive 需刻意激进打法真人样本，另做采集/A/B（禁止猜值）。
3. **v3 纳管 A 类 5/5 全部收口（2026-12-17）**：A4 桥接契约定性 + 故障熔断器 `GD_V3_FUSE`
   （默认开，连续 2 次传输失败快速回退 v2，每 10 次半开探测，零时钟）已部署 `ee1ad5e`（23/23）。
   见 `reports/v3-a4-bridge-fuse-1217.md`。

- `capabilities.js` 的 `resolveStyleKnobs(style)`：balanced→`{}`（恒等），未知值回退 balanced 且按值只 warn 一次；返回新对象不与预设共享引用；**任何脏值都不抛错**（L1-3 加固，决策热路径）。
- `STYLE_KNOBS` = `bombFloor, blockAt, teamplay, thrift, noise, topNext`；`STYLE_CFG_KNOBS` = 另 5 个（不含 `topNext`，见治理 §七）。
- **「建议中立」的边界见 `docs/guandan-l0-governance.md` §九**（四种情形 + 两条不变量 + 两个默认值必须不同）。速记：
  - 建议（托管关）= `decideWith` 四参，不带风格；建议（托管开）= `decideWithAxes` 带风格
  - `analyzeFor` 恒中立；AI 座位自己行棋带座位风格
  - 界面亮着的牌 === 托管打出的牌（`runTurnTimer` 只照 `turnSuggestion` 落子，绝不二次计算）
  - P1-A 真人建议默认档 5→3（消同步 MCTS 卡顿）；P1-C 起建议计算**异步化**：`scheduleAITurn` 只置
    代次 `_turnGen` + `setTimeout(0)`，算牌在 `publishTurnSuggestion`（异常回落 pass 兜底），
    20s deadline 从发布时刻起算；出牌/接管 `++_turnGen` 作废在途建议。详见 `reports/p1c-async-suggestion-1213.md`。
- 默认风格两个常量**刻意不同**：内核 `DEFAULT_STYLE='balanced'`（脏值清洗目标）、
  平台 `DEFAULT_ROOM_STYLE='aggressive'`（房间业务默认）。J3 断言守护，别"统一"。
- 前端默认值同源：`publicState` 四分支下发 `defaultStyle`，前端不硬编码。
- 自检：`check_style_axes.mjs` 29/29、`check_platform_style.mjs` 87/87（静态+E2E；P1-C 后含 K5 12/12）。
- v3 潜渊（2026-12-15 上线）：guandan-rl 深度强化学习引擎，单步出牌走 HTTP 调 HCX 常驻决策服务
  （`gd_decide_server.py:7101`，systemd 用户服务 `gd-decide.service` 托管，崩溃自愈/开机自启）。
  **不是**「三轴」的 v3net（那是 2026-12-07 判死的 BC 引擎，registry 已注销，勿混）。关键点：
  - 引擎文件 `engines/v3.js`（同步 decide，worker 桥接）+ `engines/v3_worker.js`（HTTP 客户端）；
  - 环境变量：`GD_DECIDE_PORT`（默认 7101）、`GD_DECIDE_URL`（默认 /decide）；
  - `sanitizeMove` 双校验：identify 可识别 + canBeat 能压过上一手（info 缺失时 identify 补算）；
  - 进贡/还贡阶段回退 v2 内置（`aiTributeCard` 本地）；
  - 用户可选：前端 `public/app.js` AI_ENGINES 平铺三选（默认仍 v1）；平台 `get_engines` 消息 +
    `lobby.js sanitizeEngineId` 白名单校验（非法 id 回退 v1）。
  - 决策服务无响应时 worker 超时 6s，decide 回退 pass（不阻塞、不抛错）。
  - **阶段2（2026-12-16，已上线 `2de4d10`）**：`GD_V3_HISTORY` 默认开（`=0` 显式关闭）。
    `gameToPayload` 追加 `history`/`played`/`lastPlayer`/`passes`/`finished` →
    `tools/gd_decide_server.py` 用 `_core.classify_cards` 反推 `(kind,key)` →
    HCX `~/guandan-rl` Rust `set_view` 新增 5 个可选参数（`history`/`played`/`last_player`/`passes`/`finished`，
    缺省 None = 旧清零语义）。**无 env 时带历史**；空历史 44.8% → 带历史 **92.3% vs v1 / 90.5% vs v2**（各 400 对 tier5）。
  - 改 HCX 侧 Rust 后必须重新 `maturin build --release` + `pip install --no-deps --force-reinstall`，
    再 `systemctl --user restart gd-decide.service`；fork 只有 `src/py.rs.bak-s1` 备份，**无 git 分支**。
- v2 谋定当前是「干净底座」：`compo`/`role` 默认关（1000 对消融证明 COMPO 负贡献 -8~-9、ROLE 中性），
  实际跑 tier2 启发式 + 残局求解 + 贡还策略。env `GD_V2_COMPO=1` / `GD_V2_ROLE=1` 可开层做消融。
- v2 阶段二新增两层（2026-12-10，均**默认关**，待 A/B 校准）：
  - `GD_V2_TEMPO=1`：领出时的炸弹空放闸门（`engines/v2/tempo.js`）。
    判据是与 L0 `estimateHands` 比较「炸出去 vs 走普通牌」的剩余手数，不省手数即空放。
    同时覆盖残局短路内的候选（`solveEndgame` 目标函数无炸弹成本，占真空放的 64%）。
  - `GD_V2_TOPGUARD=1`：对手临门时的领出顶牌（`engines/v2/topguard.js`）。
    离线实测：对手剩 ≤3 张的「出单张送牌」**是空集**，v2 缺的是统一的顶牌概念、
    不是某个 bug，因此本层收益只能靠 A/B 定，不作离线结论。
  - 回归工具：`tools/v2_mistake_repro.mjs`（只读，重跑真实样本并统计两类错误）。

- **2026-12-16 新增三旗**（均已在 `dsh.experiments.json` 登记、`tools/check_experiments.mjs` 纳入权威清单，
  `dsh.cluster.json` env 透传已同步；默认 0 = 旧行为逐字节等价）：
  - `GD_ENDGAME_SUIT_KEY`：残局 `handKey` 花色串键修复（C1，见 `reports/endgame-suit-key-c1-1216.md`）。
  - `GD_MCTS_PASS_SAME_WORLD`：MCTS 过/出同世界比较修复（P1-2，集群 400 对 50.0% 中性，未启用）。
  - `GD_MCTS_FIXED_BUDGET`：MCTS 固定预算替代墙钟（P1-1，集群 400 对 47.6% 中性，未启用）。
  两 P1 若将来启用需按各自场景补 v2 独立 A/B；详见 `reports/mcts-planA-closeout-1216.md` §二/§六。

## 8. 文档

- 治理口径：`docs/guandan-l0-governance.md`（唯一权威）
- 索引：`docs/README.md`；旧简报在 `docs/archive/`（仅考古）
- L0 重构报告：`/root/workspace/MUSE/guandan/reports/game-foundation.md`（全部报告在 `reports/`）
- 基线历史：`docs/baseline-trend.jsonl`（只追加，不改写）

## 9. 已完成阶段（截至 2026-12-06）

| 阶段 | HEAD | 结论 |
|---|---|---|
| L0 收官 | `f290e32` / `4fdbf9d` | 契约 19/19、双端同 hash、生产重启生效 |
| L1-1 + 时钟修复（**合并提交**，未按建议拆 L0.2） | `57befe5` | 见下 |
| L1-2 决策层消费 styleKnobs | `bc7ec45` | balanced 零行为变化 |
| L1-2a 旋钮清单单一真源 | `7001269` | `STYLE_CFG_KNOBS`（不含 topNext）+ rollout 中立性存档 |
| L1-2b 确定性机器门禁 | `9b1c320` | `check_determinism.mjs` 12 组，含反向验证 |
| L1-3 平台接线 | `1e6030d`→`3287f15` | 三处决策点分流；`check_platform_style.mjs` 新建 |
| L1-3C 托管风格开关 + 封盘保留风格 | `30db4de` | 开关默认关；封盘往返不丢 aiStyle |
| L1-3b 默认风格统一出口 | `25d5f41` | `DEFAULT_ROOM_STYLE`；内核 `DEFAULT_STYLE` 继续保持 balanced |
| L1-3c 界面牌==出牌牌 + 前端默认值同源 | `40b2a69` | 托管不再二次计算；`publicState` 四分支下发 `defaultStyle` |
| L1-4a 数据证成 + 跨档位缺陷修复 + 采集链路 | `f83a7b1`→`0cf9f6f`→`e259ddf` | 拒绝猜值（`L1-4_BLOCKED_DATA`）；MCTS 候选种子按真实档位（400 局配对 A/B 中性）；铁律 14 |
| L1-4b conservative 填值 | `c3b5531`→`e7ac951` | 真人样本校准 `{bombFloor:0.8,noise:0.16}`；aggressive 仍空；风格轴 29/29；40 局 FAIL 经同批 seed 对照证实为批次偏斜 |
| L1-4 P-1 MCTS 档位解耦 | `f83a7b1` | 候选种子按真实档位；配对 A/B tier4 50.0%/tier5 49.6% |
| L1-4 采集链路（纯记录 + 隔孙子进程） | `0cf9f6f` | 已上生产，开关常开，等真人样本 |

### L1-4 当前状态（2026-12-07 总控复核，下一会话从这里接）

**用户口径已变：早期报告写「主体未完成」是写报告当时的快照（conservative 尚未填值）。
如今 conservative 已填值上线，L1-4 的阶段目标已达成。详见 `docs/guandan-l1-archive.md` 与治理 §十。**

- 状态标记：`L1-4_CAPTURE_DEPLOYED` → `L1-4_DONE` → **`L1-4_VERIFY_DONE`（2026-12-07 独立复证通过，L1 主体收官）**。
  conservative 填值完成并经两批独立样本（362+382=744 条）交叉验证；aggressive 留空是数据结论，不是欠账。
- **当前 `STYLE_PRESETS`**：balanced `{}`（恒等）/ conservative `{bombFloor:0.8, noise:0.16}` /
  aggressive `{}`（数据不足，拒绝猜值）。线上唯一行为变化 = conservative。
- baseline 权威值 45.7%±5 **未修改**，窗口未放松。
- 待办顺序（2026-12-07 校正）：
  1. ~~用户打 6–10 局 tier2~~ **已完成**（2026-12-07）：382 条 v1/tier2 有效样本，
     原始 1074 条含 692 条 v2 已剔除；样本归档 `data-samples/`；复证结论见
     `reports/game-foundation.md`——**填值不改**；
  2. `bash /root/workspace/MUSE/guandan/pull-and-scan.sh` 拉样本 + 自检 + 旋钮扫描
     （或手动 `scp` + `node tools/style_scan.mjs --in /tmp/sc.jsonl --tier 2 --min 200`）；
  3. 凑够 ≥200/旋钮/档位后做单旋钮 A/B → 组装 1–3 个强证据旋钮 →
     改写 `check_style_axes` A 组 → 三风格两两差异率 → baseline → 确定性 12/12 →
     托管 E2E（`L13_STYLE_TIMEOUT=1`）；
  4. ~~topNext 接入~~ **已判定挂起**（2026-12-07）：领出分歧 66.7% 偏保守但样本仅 90 条且混杂，
     未达门槛 → 维持忽略。详见 `reports/game-foundation.md`。**L1 尾账关闭。**
  5. `tools/style_scan.mjs` 的科学版改进**已于 `e7ac951` 提交**，dev/prod 两端均为 166 行
     `decide(g,seat,tier,knobs)` + 同口径基线版本（旧记录「未提交」已失效，2026-12-07 复核）；
  6. **新发现并收口**：prod 7002 隔离实例 21:26 旧进程已于 2026-12-07 11:12 重启（PID 3525342），
     现运行当前代码。验证新行为前按此 PID 核对。

### L1-4 的两条硬教训（不要再踩）

1. **绝不在线上决策路径插对照/扫描**——实测会让整局 4/5 的决策全变（治理 §10.2 铁律 14）。
2. **基线口径必须与候选一致**——拿 tier5 建议去减 tier2 候选，Δ 全是假的。

**L1-1 实测结论（已独立复核）**：
- 时钟修复价值极高：同 seed 连跑两次从「12/12 不一致」→「0/12 不一致」；修复前后 120 局 A/B 逐字节完全相同（低档 45.0%）；40 局基线 47.5% 不变。
- 三处修复：`endgame.js` 节点预算 6000、`belief.js` 去 5ms 闸门、`ai_mcts.js` 默认 `Infinity`（`GD_MCTS_TIME_BUDGET=1` 恢复旧行为）。
- 三轴通道打通：`resolveStyleKnobs(balanced)`→`{}`，`decideWithAxes` 把覆盖集作为第 5 参真传到 `engine.decide`，但 **v1/v2 引擎仍忽略该参** → style 仍不影响决策。
- 自检 `tools/check_style_axes.mjs` 17/17（决策级 2304/2304、整局 48/48）。
- **教训**：报告写了「prod 门禁全绿」但漏了重启服务；总控检查进程启动时间才发现进程内存仍是旧代码。
  → **规则：部署后必须核对进程启动时间晚于代码提交时间**（`ps -eo pid,lstart,args | grep platform/server.js`），不能只看磁盘 hash。

## 10. 指令模板

新会话收到「读 HANDOFF，做 L1-N」时：
1. 先跑 §1 三条门禁确认起跑线干净；
2. 只做该条任务，**不顺手改别的**；
3. 交付前跑 §1 门禁 + 该条专项自检；
4. 按 §3 双端同 hash，按 §4 部署生效；
5. 写报告 `/root/workspace/MUSE/guandan/reports/L1-N-report.md`，末尾写 `L1-N_DONE`。

## 11. 阶段收尾清单（2026-12-07 立，防止漏步）

每个阶段收尾按序做四步：

1. 报告写进 `guandan/reports/`，末尾写 `<PHASE>_DONE`；
2. 更新 `guanlan-06-reports.md` 索引（含「类型」列）；
3. `md2note sync <报告> --notebook programer/掼蛋AI工程 --title "<标题>" --no-suffix`；
4. `ssh tc "joplin sync"`。

现状快照只在本文 §七 与 `guanlan-03-axes.md` 维护，其余文档只写指向
（见 `INDEX.md` §二「现状快照单一来源」）。
