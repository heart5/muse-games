> **归档导航** ｜ 历史月份：[2026-11 归档](:/682b4ca5e2b644d4b50109255e6dec35)

# 掼蛋项目维护日志

> 从 `system-changelog.md` 及其月度归档按「掼蛋 / muse-games / GD_ / 7101 决策服务 / 集群 A/B」口径逐条抽出，原文照搬、日期倒序；对应日期的系统日志仅留一行指针。
> 项目权威入口见 `muse-games/docs/INDEX.md`；平台侧后台与增长统计见 `guandan-admin-growth.md`；技术手册见 `guandan-replay.md` / `guandan-watch.md` / `guandan-ai-research.md`。
> 新变动按 `ops-docs` 收尾六步直接写入本篇，不再写 `system-changelog.md`。

---

### 2027年1月3日

#### 新近真人对局复盘（m147–164）+ P1 非炸压队友抑制 A/B 中性略负（01:3x~02:4x）

- **新近真人对局只读审计**（m147–164，2026-12-30 6 场 + 2027-01-02 12 场；18 场 / 1558 手 / 1098 AI 决策，v3 tier5 room_16）：P3 埋点首度落库且完整——`tributeSource` 36/36（`shared-tribute-strategy` 19 全为 AI 还贡、`aiTributeCard-fallback` 17 全为 AI 进贡）、`v3L0Post` 4 条全为 `no-lead-bomb`（与回放重算一致）、`v3Fallback` 5 条全为 `sanitize`；C4 还贡不再送 2（0/19，19/19 吻合 `chooseReturn` 双模式，均值 naturalValue 7.05）；C1 P0/P2/P1 零失误。仍存：E5 非收官过炸弹 4/1098=0.36%（默认关，未改）、E3 临门 15/44 个场景 pass、**partnerSteal 非炸压活跃队友 15 例=1.37%（当前最大可做）**、sanitize 误拒领出对子 2 例。AI 队胜 14/18=77.8%（小样本不显著）。报告 `reports/realgame-audit-20270103.md`（commit `2854712`）。
- **P1 实现**（`6ca767e`）：新 per-decision flag `GD_V3_STEAL_PARTNER_SUPPRESS` 默认 `"0"`，在 `v3.js:postprocessL0()` P2/P3 之后：非领出、非炸弹、非一把走完、队友领出且剩牌>0、`oppMin>2` → pass（`v3L0Post="yield-partner-nonbomb"`）。账本 `v3-steal-partner-suppress` active（账本 50 条 / 45 flag）；单测 4 项、`npm test` 355/355、`check_experiments` 0、`check_determinism` 12/12；真实回放切片 7/7 非炸压队友候选改 pass。
- **400 对真 ON/OFF A/B**（任务 `ab`，6 节点：本机proot/WSL(i7)/Pixel6Pro/恒创云HCX/腾讯云Win/腾讯云TC；P50Pro 与华硕离线跳过）：HCX 同 bundle `93fd848cd6d8` 40 对归属自检通过（ON恒偶 60.0% / ON恒奇 35.0%，互补 95.0%，探针 1697/1713）；50 段覆盖 `[0,400)` 0 缺口 0 重叠 err=0、808.1s：ON **390 : 410** OFF = **48.8%**，Wilson CI95 **[45.30%,52.21%]**，z=-0.71 → **统计中性略负、未达预注册正向门槛，维持默认关不部署生产**，保留分支与证据 `reports/p1-steal-partner-suppress-ab-20270103.md`（计划 `reports/p1-steal-partner-suppress-plan-20270103.md`）。
- 生产同步：HCX `~/work/muse-games` 与 `/data/work/muse-games` 同一 inode（工作副本即生产仓库）；维护日志落库 pull 后生产 HEAD 到 `892af31`，重启 `muse-games.service` 对齐（`verify_deploy` **27/27 PASS**，线上 `P1=false / E5=false / C4=true / C1=true`，行为未变）。P1 分支默认关留证据。
- **E3 临门顶牌切片归因**（仅分析不立项）：44 个「对手领出且剩≤2张、AI pass」场景中能压的 15 例，拆开后 9 例是对手已走完（prevLeft=0，压已无意义）、真·临门仅 6 例（0.55%），其中仅 1 例非炸可压（152:69 ♥A），余 5 例需动炸弹；不建议硬规则，性价比低。报告 §8。
- **sanitize 拒绝原因观测 `v3SanitizeReject`**（`c9b3d23` 纯观测，生产已部署 `c9b3d23`+docs `08db8fe`，`verify_deploy` 27/27）：`sanitizeMove` 6 类归因（malformed/empty-cards/pass-on-lead/card-map/identify-throw/unidentified/cannot-beat）→ `decision_context.meta.v3SanitizeReject` 仅 sanitize 回退落键，`arena_core` diag 直方图；复现排查 m148 s63 对 2 实测 sanitize 通过（`/decide` 一对3返回 [2,1,[4,7]] 两不同类型），2 例误拒待真实落库定位。

---

### 2026年12月30日

#### E5 过炸弹抑制 A/B 中性略负 + P3 生产可观测性部署（01:2x~01:4x）

- **E5 实施与实证**（muse-games `9a3a97a`）：新 per-decision flag `GD_V3_OVERBOMB_SUPPRESS` 默认 `'0'`（未部署生产默认开），在 `v3.js:postprocessL0()` P2 后加 P3：非领出、非一把走完、`oppMin>2` 且 `isBombPlay` 时若有 `canBeat` 非炸替代则改出（`v3L0Post='no-overbomb'`）。真实回放切片（`/tmp/e5_slice.mjs`，post 段 39 个非收官炸弹）：`=1` 改变 7 个决策，含 m136 s6 / m139 s24 / m139 s68 / m140 s47 全部 4 个已核实 E5 浪费案例；证据见 `reports/e5-overbomb-suppress-plan-20261229.md`。
- **400 对真 ON/OFF A/B**：同 bundle `25b863089b01` HCX 本地 40 对归属自检通过（ON恒偶 65.0% / ON恒奇 35.0%，互补 100.0%，探针 1668/1714 条）；正式集群任务 `20261230-012800-e47a5f14`，7 节点、50 段覆盖 `[0,400)` 0 缺口 0 重叠 err=0、921.4s：ON **383 : 417** OFF = **47.9%**，Wilson CI95 **[44.43%,51.34%]**，z=-1.20 → **统计中性略负、未达预注册正向门槛（≥53% 且 CI 下界>50%），维持默认关不部署生产**，保留分支与证据 `reports/e5-overbomb-suppress-ab-20261230.md`。
- **ufw 清理后的自检口径**：本机 proot 40 对自检走 17101 SSH 隧道（`/decide` 600–2200ms vs HCX 本地 70–95ms）在 30min 超时内无法完成，改为 HCX 同 bundle 同链路自检通过后正式跑加 `--no-selfcheck`；各节点正式跑仍按 `nodes.json` `envOverride` 走本地回环。
- **P3 生产可观测性部署**（muse-games `88eb750`，随文档 `2319a09` ff-only 上线）：`decision_context.meta` 增 `v3L0Post` 标签（yield-finish/yield-bomb/no-lead-bomb/no-overbomb）与 `tributeSource`（shared-tribute-strategy / aiTributeCard-fallback），纯观测零决策变化；`npm test` 351/351、`check_experiments` 0（49 条/44 flag）、`check_determinism` 12/12。HCX 生产 `c9b75a2`→`2319a09`、重启 `muse-games.service`（2 条旧 paused 孤儿 match、3 个封盘房间恢复 3/3），`verify_deploy` **27/27 PASS**，生产进程 `E5=false / C4=true / C1=true`，P3 埋点冒烟（默认不落键、传值即落）通过。未改 `public/`、未碰 :7002/:7101 与生产数据。

### 2026年12月29日

#### 掼蛋新近真人对局复盘与优化候选（22:2x，m110–146 / 2181 AI 决策）

- **只读复盘**：HCX 生产 `data/muse.db` 只读导出（`/tmp/prod_guandan_snapshot.json`），按 `decision_context` + `matches.tribute` 逐手核算；C4 生产默认开部署点 `13:14:16Z` 分为 post（m136–146，652 AI 决策，AI 还贡 10 次）与 pre（m121/123–135，861 决策，AI 还贡 11 次）、older（m110–120，668 决策）。
- **C4 机制级实证**：AI 还贡送「2」（最大单牌）比例 pre **10/11=91%**（older 7/9=78%）→ post **0/10=0%**；平均还牌 naturalValue 13.91→6.80；post 10/10 吻合 `chooseReturn` 双模式（还队友 4/4 均 4/5 小牌「投桃报李」，还对手 5/5 均 8/9 中位牌「拆桥断后」）。旧 `aiTributeCard` 的 `pickReturnCard` 按 naturalValue 升序实质送出最大单牌——这是用户「还得好对整体牌局有助益、胜率上不明显」的机制依据；小样本胜负无可见跃升，与 400 对镜像 A/B 中性一致。
- **C1 护栏与仍存失误**：P0 一把走完没走 0/2181、P2 领出炸弹空放 0/2181、P1 炸活跃队友 post 0 / pre 0、E1 压已走完队友且非阻拦 post 0 / pre 2；仍存 E5 有非炸可压却甩炸弹 post **6/652=0.92%**（m139 s24/s68、m140 s47、m136 s6 等）、E3 对手临门有牌可压却 pass post **4/652=0.61%**（含 m138 s77 持 5 个 10 炸弹却 pass）、非炸压活跃队友 post 4/652=0.61%（pre 15/861=1.74%）。
- **优化候选**（未实现）：P0 **E5 非收官过炸弹抑制**（`v3.js:postprocessL0()` P2 后，新 flag per-decision + 6 例回放切片 + 400 对 `v3@v3` A/B）；P1 E3 临门顶牌策略切片归因；P2 `shouldYieldToPartner` 扩展到非炸高牌；P3 `decision_context`/`match_actions` 补记 `v3L0Post` 命中、`v3Fallback` 原因、还贡来源；C1 生产默认开维持不动、可拆 P0/P1/P2 独立 flag 再归因。落纸 `reports/realgame-audit-20261229.md`（muse-games `c9b75a2`，已 ff-only 同步生产，纯文档无重启）。

#### 掼蛋 C4 `GD_V3_TRIBUTE_REUSE` 生产默认开并部署（21:0x~21:1x，`57dcb9c`）

- **背景**：前序链路修复（C4 per-decision + 对打台真贡还 `tributePhase` + H6 防线恢复 + 集群 `A@A` 预检）与两轮 400 对 `v3@v3` tier5 集群真 ON/OFF 复核已完成：C4 有效重测 412:388=51.5%（CI95[48.04,54.95]，err=0）、C1 复核 394:406=49.25%（CI95[45.80,52.71]，err=0），统计均中性；生产当时仍默认关 C4、默认开 C1。
- **用户决定**：用户指出「贡还贡如果还得好，对整体牌局肯定是有助益的，但不会那么明显」，明确要求先把贡还开关打开、部署生产，再继续研究；按明确指令覆盖原「中性则不部署」建议。
- **改动**（muse-games `57dcb9c`，已推 GitHub）：`games/guandan/engines/v3.js` `resolveV3TributeReuse` 改 `env.GD_V3_TRIBUTE_REUSE !== '0'`（默认开，`=0` 显式关回逐字节等价旧路径；per-decision 读取、零时钟、进贡语义不变）；同步 `dsh.experiments.json` / `dsh.cluster.json` 默认 `'1'`、治理表、`v3.test.js`（新增默认开探针回归）及 `reports/c4-tribute-ab-reeval-20261229.md` §0 用户处置说明（保留中性实测数字）。
- **生产部署**：HCX `/data/work/muse-games` `git fetch && merge --ff-only origin/main`（`599a173`→`57dcb9c`，顺带带入此前未部署的 C4 真贡还链路与 C1 per-decision 修复；无 `public/` 变更故无需 bump 资源版本号）；重启 `muse-games.service`（:7001，重启前仅 1 条 8h 前 paused 房间的孤儿 match 与 3 个封盘房间，重启后恢复 3/3）；未碰 :7002、gd-decide(:7101) 与生产数据。
- **自验**：`v3.test.js + arena_core.test.js` 37/37、`npm test` 全绿、`check_experiments` 0（48 条/43 flag）、`check_determinism` 12/12、L0 16/16；`verify_deploy.mjs https://muse.xilong9.com` **27/27 PASS**（startedAt 晚于提交）；生产进程 `resolveV3TributeReuse()===true`（未设 env），真实还贡局面策略选牌与 `chooseTributeAction` 一致、与最小合规牌兜底不同且 `submitTribute` 合法。回滚：`GD_V3_TRIBUTE_REUSE=0` 或回退 `57dcb9c`。

#### 掼蛋 C4 真贡还链路 400 对有效重测 + C1 真 ON/OFF 400 对复核（19:2x~20:5x）

- **根因**：旧 C4 评估（399:401=49.9%）与旧 C1 采纳依据（89.75%）均口径无效——C4/C1 原为 module-load 常量导致死开关，`arena_core` 不传 `lastResult` 故离线对打台 0 次贡还，旧 C1 是 `v3@v2` 无 OFF 臂；`ab_collide` 曾硬覆写 `readTiming` 绕过 H6。
- **修复**：C4/C1 双 flag 改 per-decision；`arena_core.runGame` 增 `opts.withTribute` 经 seeding 局产生 `lastResult` 真进 `PHASE.TRIBUTE`；`ab_core.runMirrored` 同步；`ab_collide` 移除 `readTiming` 硬覆写、由账本 `tributePhase` 驱动；`dsh.cluster.json` 同步两条 active 摘要；dsh-cluster `048eace` 让 `assertEngineMatchesDeclaration` 支持同引擎镜像 `A@A`。
- **结果**：两轮均 7 节点、400 对/800 局、`v3@v3` tier5、50 段 `[0,400)` 0 缺口 0 重叠 err=0。C4 任务 `20261229-192333-d45a341a`：ON 412:OFF 388=**51.5%**（CI95[48.04,54.95]）判中性；C1 任务 `20261229-202137-027064cf`：ON 394:OFF 406=**49.25%**（CI95[45.80,52.71]）中性略负，原采纳依据不成立，生产默认开暂维持待用户决定。
- **落纸**：`reports/c4-tribute-ab-reeval-20261229.md`、`reports/c1-l0-post-onoff-reeval-20261229.md`，账本/治理与旧报告标旧评估无效；提交 muse-games `a25e55a`→`8278849`、dsh-cluster `048eace`。华硕 WSL 在 C1 跑批期间重新入池领活（8 对 ON:8 OFF:8），待开机专项验收 17107 隧道。

#### 掼蛋后台维护日志渲染结构化 + 生产 JWT_SECRET 补齐（18:2x~18:3x）

- **背景**：上一轮项目化收尾遗留两项——后台内嵌维护日志退化为纯文本（丢标题/代码块样式），以及生产 `muse-games.service` 缺 `JWT_SECRET` 实际走 `DEV_SECRET`（任何人可伪造管理员 token）。
- **渲染修复**（muse-games `599a173`）：同源代理改为提取 Joplin 公开页 `#rendered-md` 并白名单保留 h1–h6/p/li/blockquote/pre/code.inline-code 等标签、剥离全部其他属性与脚本，前端按后台主题渲染；`npm test` 344/0、测试与生产 fast-forward 部署、`verify_deploy` 27/27 PASS，代理实测 250287 字符含 160 个 `<h4>` 与 2601 处 `inline-code`。
- **JWT_SECRET 补齐**：查证 `/etc/muse-games-mail.env`（600）不含 `JWT_SECRET`，12-21~12-29 系统快照与异地备份均无旧值可恢复，判定该值在 12-21 快照回退时丢失；按凭据红线不复用测试 secret，用 `openssl rand -hex 32` 新生成并追加进 600 env 文件（旧文件备份 `muse-games-mail.env.bak-prejwt-20261229`、600），`daemon-reload` + 重启；进程环境 secret 长度 64、health 正常、`verify_deploy` 27/27 PASS、管理员鉴权代理冒烟通过、未回显任何明文。
- **影响**：轮换后旧 token 全部失效（在线用户需重新登录）；生产 3 个封盘房间与数据均未受影响。


#### 管理后台活动日志全覆盖与信息丰富化（17:0x~17:3x，`a6a00ad`，v=`1798536619320`）

- **背景**：用户评估后台「信息更丰富一点」，明确要求日志不只记管理员改人，创建、新进、关键操作都要有；选定 P0（日志补全）+ P1（展示增强）一起做，粒度含登录失败与安全拒绝，不记逐手出牌。
- **问题**：原 `admin_audit` 仅 8 个 action（生产 16 条全是 `mark_test`），`events` 仅白名单 `app_launch` 且需登录态、后台无读取入口；`login_log` 只记成功登录；改资料/邮箱/密码/注销/踢设备、房间与对局生命周期全无后台日志；`matches`/`match_actions`/`events` 等 8 张表后台完全不读。
- **改动**：新增 `activity_log` 表 + `platform/activity.js`（`safeDetail` 递归剔敏感键≤500、`recordActivity` 写入静默）；43 处关键操作埋点覆盖账号/邮箱/会话安全拒绝/房间/对局/系统维护；`POST /api/events` 去登录门槛支持匿名 `app_launch`（`muse_did` 设备维）；`admin` API 扩展 `stats.matches`/`funnel`、`activity`、`audit` detail+筛选分页、`events`、`players`/`rooms`/`devices` 富字段；前端 8 tab（新增「动态」）、审计 before/after/IP 详情、对局与漏斗卡、统一分页/自动刷新/加载态；新增 `platform/activity.test.js`。
- **验证**：`npm test` 344/0；HCX 测试实例 :7002 Playwright 393/360 双宽 8 tab 切换无横向溢出、pageerror 0，实测匿名 `app_launch`、`login_failed`、`user_register` 与封/解封 audit before/after/IP 渲染正常；生产/测试 `git fetch && git reset --hard origin/main && systemctl restart` 后 health ok、公网 `https://muse.xilong9.com` 200，生产 `roomsActive==suspendedRooms==3` 全部恢复。
- **口径**：酒令分无流水表，`jiulingGranted/jiulingSpent` 固定 0 不编造，新增确定性 `jiulingBalance`；验证码失败只在路由层写 1 条（带 actor/IP/reason），不在 `verifyCode` 重复写。

#### 掼蛋 C4 还贡复用 400 对集群 A/B 判中性（04:2x~04:5x）

- **实验**：`GD_V3_TRIBUTE_REUSE=1 vs 0`（默认关）、tier5、`v3@v2` 固定种子镜像 400 对 / 800 局；首跑 `20261229-022823-d93579fb` 完成 368 对（4 段因节点机会耗尽放弃），两次 `--resume` 补齐 32 对（其中 HCX 一段挂起，按 PID 文件清理后排除 HCX 续跑）。
- **结果**：账本合并 50 段覆盖 `[0,400)` 0 缺口 0 重叠 err=0；ON **399 : 401** OFF = **49.9%**，Wilson CI95 [46.42%, 53.33%]，z=-0.07。未达预注册正向门槛（≥53% 且 CI 下界 >50%）→ **判中性，维持默认关、不部署生产**；口径统一价值已由 92/92 还贡切片烟测验证。
- **落纸**：`reports/c4-tribute-ab-20261229.md`、账本 `v3-tribute-reuse` 结论、治理 doc 同步，muse-games `4553845` 已推。

#### 7101 隧道统一化推广：WSL(i7)/腾讯云TC/腾讯云Win 三台落地（01:5x~02:1x）

- **背景**：三台手机节点隧道接入后，按用户确认推广 `envOverride + 本地 -L + A2 逐节点探活` 到其余主机，避免出口 IP 漂移与继续加 ufw 白名单；一次只动一台，逐台自验。
- **WSL(i7) 17104**：Toshiba WSL2（machine-id `bd369ebd…`），用户级 systemd `~/.config/systemd/user/v3-decide-tunnel.service`（Linger=yes 开机自启），`nodes.json` `df40a3a`；health 200、A2 `node.dep-check ok:true`、3 节点烟雾 err=0。
- **腾讯云TC 17106**：系统级 `/etc/systemd/system/v3-decide-tunnel.service`（`User=baiyefeng`，仅绑 127.0.0.1，未动 TC ufw/fail2ban/sshd），`nodes.json` `51f971b`；health 200、A2 ok、烟雾 err=0。
- **腾讯云Win 17105**：Git Bash `C:\Users\Administrator\v3-decide-tunnel.sh` + 隐藏 VBS + 计划任务 `V3-Decide-Tunnel`（BootTrigger + 每 5 分钟，S4U 免密，`/RU Administrator`）；直连 HCX 12403（部署既有 `id_rsa_hp20200826` 私钥，未回显），`nodes.json` `bd11d63`；health 200、A2 ok、重复触发无第二 ssh、烟雾 err=0。
- **未动**：生产服务。HCX ufw 7 条 7101 白名单已于 12-29 22:1x 经用户确认全撤；ASUS-WSL 17107 已落地并验收 ALL_OK。
- **热加载代码事实**：A2 门禁 `bin/cluster.mjs:1623` 开局剔除离线节点时清空 `latejoinPool`，故「离线开跑、中途上线」热加入只在无 A2 门禁任务生效（`node.latejoin`）；v3ab 场景对应「开局在线→中途断链→`node.revive` 自愈」。

#### 掼蛋 A3/A4 零行为变化护栏提交（01:4x~01:5x）

- **背景**：路线图 `reports/optimization-roadmap-20261228.md` 的 A1/A2/C1 已收口，剩 A3 `sanitizeMove` 防御与 A4 V3 输入边界护栏未落纸；用户要求按最新 `AGENTS.md` 分层委派纪律派子代理执行、主代理验收。
- **改动**（muse-games `3a81a75`，已推 GitHub；未部署生产，改动仅异常路径）：`games/guandan/engines/v3.js` `sanitizeMove` 对 `kind=0` 增加领出方不能过校验（对齐 `game.js:195-199`），对 `prevInfo && !canBeat(info, prevInfo)` 增加 `(info.alts||[])` 候选恢复（对齐 `game.js:222-229`），未改 postprocessL0 / 回退分类 / 时钟 / 牌力字面量；`games/guandan/v3.test.js` 新增 A3 三用例 + A4 边界护栏（真实 `createGame+play` 后 `passes=0`、`buildHistory` 丢 pass、`decideTribute` null、`V3_CAPABILITIES` 两项 false）。
- **验证**：`node --test games/guandan/v3.test.js` 29/29；`npm run test:full` 334/334、契约 14/14、L0 16/16、账本自洽、确定性 12/12；旧/新 `sanitizeMove` 在同一真实对局 418 个正常路径输入上 `JSON.stringify` 逐字节等价（diffs=0）。
- **后续**：华硕 WSL 17107 隧道 + 自启已于 12-29 21:5x 开机后全远程落地并验收 ALL_OK（8 节点全切本地 -L）；HCX ufw 7 条 7101 白名单已于 22:1x 经用户确认全撤。

#### 三台手机节点经本地隧道接回 HCX:7101（00:0x~01:0x）

- **背景**：本机proot / Pixel6Pro / P50Pro 的 7101 直连被 HCX ufw 限源挡住（手机出口 IP 动态、不在白名单），v3ab A2 门禁把它们当不可达剔除。方案：每台手机本地起 `ssh -L 127.0.0.1:<端口>:127.0.0.1:7101 hcxbaiyefeng`，不碰 HCX ufw。
- **隧道**：本机proot `17101` → `/root/bin/v3-decide-tunnel.sh`（PID `/run/v3-decide-tunnel.pid`、flock 单实例、日志 `/var/log/v3-decide-tunnel.log`，由 `/root/bin/ensure-reverse.sh` 步骤 3b 幂等拉起）；Pixel6Pro `17102` / P50Pro `17103` → 各 Termux runsv 服务 `$PREFIX/var/service/v3-decide-tunnel/run`，并把端口加入 `~/sbase/tunnel_guard.sh` 的 PORTS 自愈。三台 `curl 127.0.0.1:<端口>/health` 均 200。
- **集群**：`config/nodes.json` 三台手机加 `envOverride: {GD_DECIDE_HOST:"127.0.0.1", GD_DECIDE_PORT:"1710x"}`，其它节点不变；`bin/cluster.mjs` 新增 `envPrefixFor`，AB/experiment/bench/gen 都按节点合并 env；A2 门禁按节点 `envOverride` 构造探活 url（`requiredHealth.portEnv=GD_DECIDE_PORT`）并对每个节点记 `node.dep-check`。实测 6 个在线节点探活全 ok，P50Pro 仅因临时掉线被剔除。
- **权重**：用户确认按公式 `weight=(procs/baselineMs)/(6/183)` 重算全部 8 节点：本机proot 1.00、WSL 0.89、Pixel6Pro 0.76、HCX 0.45、Win 0.36、TC 0.14、P50Pro 0.08、华硕 1.79。
- **验证**：`DSH_CLUSTER_LAN=0 GD_DECIDE_HOST=149.30.242.156 node bin/cluster.mjs --task v3ab --games 2 ...` 跑通；本机proot（17101）与 Pixel6Pro（17102）分别以隧道跑出 2 局 err=0；全队列 dep-check 全 ok、本机proot 2 局 3:1。
- **提交**：dsh-cluster `8b5e0f9`（envOverride+门禁）+ `adbe34a`（删旧 envPrefix）；muse-games `a5b3c21`（只加 `portEnv`，未部署生产/不改代码路径）。P50Pro 瞬时掉线后自愈，隧道与 guard 已补齐。
### 2026年12月28日

#### 掼蛋 C1 `GD_V3_L0_POST` 默认开部署到生产（23:4x~23:5x）

- **背景**：C1（B3 L0 候选复评）经 400 对 tier5 镜像 A/B 验收 89.75%（718:82，CI95[87.45,91.67]，err=0，fuse=0）采纳并默认开，muse-games `fe76cbb` 已推 GitHub（含 A1 `v3Fallback` 分层观测、账本/权威清单 42 flag、治理文档与四份报告）。
- **部署**：HCX 生产 `/home/baiyefeng/work/muse-games`（=/data/work/muse-games）`git fetch origin main` → `git reset --hard origin/main`（`78e94e2`→`fe76cbb`）→ `systemctl restart muse-games`；重启前确认无进行中对局：`matches ended_at IS NULL`=0，仅 2 条 12-23/12-25 孤儿 `match_sessions` 与 2 个 `suspended_rooms`（重启后已恢复 2/2）；`startedAt` 2026-12-28T15:47:06Z。注意：仓库 `deploy.sh` 里的 `$HOME/Codebase/muse-games` 路径自 12-21 重建后已失效，本轮改用现行 `fetch+reset+restart` 流程，脚本本身未改。
- **验证**：`tools/verify_deploy.mjs https://muse.xilong9.com` **27/27 PASS**；:7001 `/api/health` `ok=true, engineDefault=v3, engines=["v2","v3"]`、`muse-games` 与 `muse-games-test` 均 active；线上 HEAD=`fe76cbb` 含 `resolveV3L0Post` 默认开（`GD_V3_L0_POST !== '0'`）。未改 public/ 故无需 bump 资源版本号；未碰 7002、gd-decide（7101）与生产数据。

#### 掼蛋侧 GPU 相似检索封装与集群文档收尾（13:3x）

- 纯新增 `life/muse-games/tools/gpu_similar.mjs`（不动 v1/v2 与生产引擎）：`createSimilarBackend()` 优先华硕 `127.0.0.1:18992/similar`、不通回退 CPU；`vectorizeDeal`/`loadReplayCases` 向量化 `replay-1205.json` 157 局（33 维检索原型）。华硕本机实测 GPU/CPU top5 索引完全一致、分数最大差 0；157 局量级首次 GPU 请求 1932ms（含冷启动），CPU 更划算，等 v3 扩到几千~几万局面再切。
- 文档落纸：`dsh-cluster.md` 新增 §二十一（华硕WSL 入池 8 节点、GPU 不进 cluster 调度、桥接架构与调用边界）、`asus-gpu-plan.md` §六补封装说明；同步 Joplin/git。
### 2026年12月27日

#### 掼蛋 V3 观测性 + V1 退役 + A/B 模板提交推送并生产部署（00:2x）

- **提交推送**：合并 HCX 生产工作区 14 个代码文件（V3 `v3Fallback` 回退原因分类、生产 registry 仅 v3/v2、前端/平台清理 v1 默认与兜底、决策服务观测与测试）与本地 A/B 验收文档/工具/集群配置，形成单一提交 `3ba4c1b`（19 文件，+675/-113）推到 `origin/main`。
- **生产部署**：HCX `/data/work/muse-games` 先将旧工作区 `git stash push -m pre-deploy-3ba4c1b`（保留回滚点），`merge --ff-only` 到 `3ba4c1b`；重启 `muse-games.service`（:7001）与 `gd-decide.service`（:7101，user 单元），`verify_deploy.mjs https://muse.xilong9.com` **27/27 PASS**，服务启动时间晚于 HEAD 提交时间。
- **Gate 复核**：本地与 HCX 的 L0 模块自检 16/16、平台接线 87/87、确定性 12/12、契约 14/14、实验声明自洽；`python3 -m py_compile tools/gd_decide_server.py` 通过。:7001 `engines=["v2","v3"]`、`engineDefault=v3`；:7101 `guard=true/dump=true/endgame_block=false`、监听 `0.0.0.0:7101`。
- **补跑静态资源版本号 bump**：`3ba4c1b` 改了 `public/app.js`、`public/account-ui.js` 却漏跑 `tools/bump-assets.sh`；补跑将 `index.html` 资源版本号 `1797962798361 → 1798302884175`（`78e94e2`），推送并 ff-only 到 HCX、重启 :7001，`verify_deploy.mjs` 再跑 **27/27 PASS**，公网 `/` 实测 `?v=1798302884175` 已生效（避免浏览器/Cloudflare 24h 长缓存继续送旧前端）。
### 2026年12月26日

#### V3 观测性 + V1 生产退役后 400 对镜像 A/B 验收通过（~07:18 收尾；23:1x~次日 07:1x）

- **结果**：`tools/engine_ab_template.mjs` 固定种子配对镜像 tier5 `v3@v2` 400 对 / 800 局 = **78.62%（629:171）**，Wilson CI95 [75.65%, 81.33%]，z=16.19，err=0，50/50 段全覆盖；空对照 50.0%（镜像逐字节一致 2/2）、`check_determinism.mjs` 12/12、归属互补 `sum=1` 全过。三台可达 HCX:7101 的节点（WSL/TC/Win，272 对）合计 93.57%，四台不可达节点按 v2@v2 50% 计入分母保守拉低总胜率。详见 `reports/engine-ab-v3-vs-v2-20261226.md` 与 `docs/cluster-usage.jsonl`。
- **跨机决策服务放行**：HCX `gd-decide.service` 把 `GD_DECIDE_HOST` 从 `127.0.0.1` 改回 `0.0.0.0`（备份 `.bak-cluster-20261225`），ufw 按源放行 7101/tcp 给 5 个集群出口 IP（1.204.237.227 / 122.51.102.233 / 152.136.222.169 / 1.204.237.200 WSL / 149.30.242.156 HCX hairpin）；生产 `GD_FINISH_GUARD` 恢复默认 true、guard/dump/endgame_block 均符合生产值。
- **集群配置同步与排障**：本机集群根 `/root/workspace/MUSE/guandan/muse-games` 与 HCX 同步 `tools/engine_ab_template.mjs` 并升级 `dsh.cluster.json` 的 `v3ab` worker/argTemplate（拆 `--engine-a/--engine-b`），调度器 `bin/cluster.mjs` 补 `engineA/engineB` 变量；tier5 需 `--shard-timeout 1800000`（默认 600s 不足）。此前因本机根漏同步模板导致两轮 400「局」实跑旧 `v3_vs_v1_arena.mjs`（41.0% / 42.38%）已作废。
- **Gate 复核**：L0 模块自检 16/16、平台接线 87/87、确定性 12/12；`muse-games.service` :7001 与 `gd-decide.service` :7101 均 active。
### 2026年12月24日

#### 默认免费模型切换至 Hy4.1 Flash（19:0x~20:2x）

- **21:1x 标题插件默认模型同步**：`optional-session-title-all-prompts`（标题跟随会话内容变化的插件）五份 profile 原先分两拨——本机 web/HCX/WSL/桌面版为 `workbuddy-local/wb-credit`（扣 WB 积分），headless 为 `opencode-go/deepseek-v4.1-flash`（Go 订阅到期会 403）。已全部改为 `workbuddy-local/hy4.1-flash`（免费档，与默认主模型一致），备份 `.bak-20261224-title41`，DSH `parsePatchList` 五份通过，HCX/WSL 服务已重启；压缩摘要 `summarizationModel: wb-credit` 未动。
- **20:5x 补齐桌面版与 Claude-Smart 六端**：桌面 DSH 配置经 WSL `/mnt/c/Users/baiyefeng/.dsh/profiles/desktop/cordis.patch.yml` 改（默认+4.1 选项+400K/96K+旧别名，备份 `.bak-20261224-hy41`，DSH `parsePatchList` 通过，需 Windows 侧重启 Electron App）。**Claude-Smart 影响核查**：`claude-smart` 只是别名 wrapper，模型由各机 `~/.claude/settings.json` 决定；此前仅 HCX/WSL/TC 三台已改 4.1，三台手机（Termux/P50Pro/Pixel6Pro）仍是 `hy4flash-free`（虽可继续跑旧免费档，但默认没统一到 4.1）。已把三台手机的 4 槽同步为 `hy4.1-flash`（Opus 槽保持 `deepseek-v4-pro`），备份 `.bak-20261224-hy41`。六端入口实测 `hy4.1-flash` 均 200（三手机 8791、TC/WSL 8797、HCX 8895），JSON 校验通过；五份 DSH profile（本机 web/headless、HCX web、WSL web、Windows desktop）默认均 `hy4.1-flash` 且保留旧别名。
- **20:4x 补齐**：本机 web profile 此前缺 `hy4.1-flash` 选项且默认仍为 `hy4flash-free`，已补上 4.1 选项（`Hy4.1 Flash·WB [压400K·图]`，400000/96000/[text,image]）并把默认切至 `hy4.1-flash`；WSL 默认从 `trae-local/trae-credit` 改 `workbuddy-local/hy4.1-flash`。四份 profile 现均含 `hy4.1-flash` + `hy4flash-free` 别名、统一 400K/96K，切模型不跳压缩阈值；DSH `parsePatchList` 全部通过。HCX/WSL 的 `dsh-engine-*.service` 已重启生效（注意：systemd 托管实例不要再手工 `~/sbase/dsh-web` 起 tmux，否则双实例冲突 `CONNECTION_REPLACED`；只重启 systemd 服务）。

- **背景**：腾讯 2026-12-24 发布混元 Hy4.1 flash（WorkBuddy 首发接入），官方限免至 **2027-01-31**（IT之家/PConline/公众号《混元 Hy4.1 flash》确认）。用户要求把默认免费模型改为它，并同步所有环境。
- **官方目录核实**：`/console/enterprises/personal/models` 43 项中仅 `hy4flash-free`、`hy4.1-flash` 两款 x0.00；`hy4.1-flash` 规格 1M（960K 输入）/64K 输出、强制 high 思考、可读图，带 `fieldOverrides`（`quota_continue` 时 x0.03）。**请求名必须用 `hy4.1-flash`**；`hy4.1-flash-free` 作请求名返回 400/11102（只是回显/池名）。
- **HCX 网关**：`wb_proxy.js` 的 `WB_MODELS` 加 `hy4.1-flash` / `hy4.1-flash-paid`、`WB_MODEL_ALIASES` 加 `hy4.1-flash-free`→`hy4.1-flash`、`hy4.1-flash-paid`→`hy4.1-flash`；`router-multigate.mjs` 的 `SR_WB_MODEL`、`AUTO_RE`、配额解析、`isFreeName` 四处同步。四号直连全部 200，`quota.model=hy4.1-flash`、percent 0~2、`reset_at` 各号不同（4.1 有独立按账号配额）。备份 `.bak-hy41-20261224-190719`。
- **客户端同步**：本机 web/headless、HCX、WSL 的 `cordis.patch.yml` 默认模型改 `hy4.1-flash`；HCX/WSL/TC 的 `.claude/settings.json` 四槽同步；`check_free_quota.py`、`check_four_gateways.py`、HCX `probe.py`、Termux `tmux_model.sh` 同步；各文件 `.bak-20261224-hy41` 备份。
- **踩坑与修复（重要）**：**不能把旧 id `hy4flash-free` 从 DSH 模型列表里删掉**——运行中引擎/会话记住旧选择时会直接报 `pi-ai provider "workbuddy-local" has no configured model "hy4flash-free"` (`UNKNOWN_MODEL`)，用户因此切到硅基口才跑起来。正确做法是保留 `hy4flash-free` 作为别名条目（同 400000/96000/[text,image]），只把 `agent-default-model.config.model` 指向 `hy4.1-flash`。另外，插入别名时别在原条目属性后重复写 `contextWindow`/`maxTokens`/`input`，DSH 的 YAML 解析器要求 Map key 唯一，重复键会导致启动崩溃 `Map keys must be unique`。已用 DSH `parsePatchList` 校验全部 4 份 profile 通过（本机 web/headless + HCX/WSL），用户恢复的 web profile 当前默认仍是 `hy4flash-free` 且 YAML 合法。
- **验证**：HTTPS `/gw/wb` 流式与非流式均 200；账本 `usage.jsonl` 显示 `matex2/dsh` 的 `hy4.1-flash` 连续 200（免费档 percent 1%，未扣积分）；`check_all.py` 公网 5/5 通。

#### HCX 部署 Mindustry 专用游戏服务器（05:37~06:1x，知乎调研后按用户确认实施）

- **背景**：用户想了解知乎上 Mindustry（像素工厂）的玩法与自托管可行性，确认后在恒创云（HCX）实际部署。调研通过 HCX 知识库 Workspace（`/home/baiyefeng/work/superb`）的知乎登录态完成，产出 `~/work/superb/docs/mindustry-research-2026-12-24.md` 与 `mindustry-deploy-2026-12-24.md`，并新增 `kb/bin/zhihu_search_api.py`。
- **实施**：下载官方 v160.9 `server-release.jar`（19,359,009 B，SHA256 与 GitHub release digest 一致）至 `/data/games/mindustry`；建 `/etc/systemd/system/mindustry.service`（`User=baiyefeng`、`-Xms512M -Xmx1536M`、`MemoryMax=2G`、`Restart=on-failure`、`StandardInput=null`、enabled）；配置 `name=HCX Mindustry`、`desc=HCX Mindustry server - survival`、`port=6567`、`startCommands=host Ancient_Caldera survival`、`playerLimit=10`、`allowCustomClients=false`、`autosave=true`、`motd`、`whitelist=false`；ufw 放行 6567/tcp+udp（IPv4/IPv6）；root cron 每日 03:20 跑 `/data/backups/mindustry_backup.sh` 打包 config、保留 7 份。
- **验证**：服务 active、NRestarts=0、TCP+UDP 均监听 `*:6567`，日志 `Opened a server on port 6567` + `Autosave completed`；本机 TCP 连接成功；用户手机 Android v160.9 客户端添加 `149.30.242.156:6567` 后服务器信息正常返回（`0/10 players`、`Ancient Caldera / Survival`、67ms）。
- **踩坑/注意**：官方服务端**没有 `adminPassword` 配置项**（`config adminPassword` 报 `Unknown config`），浪费了若干轮排查；进服无需密码，管理员走控制台 `admin add`。旧版 `config` 存 `config/server.properties` 的说法不准确，实际生效存储是 `config/settings.bin`（本次两个文件都维护了）；`groundZero` 地图不存在，改用 `Ancient_Caldera`。云安全组已实际放行 6567（客户端能连上即证明）。
### 2026年12月23日

#### 掼蛋大厅房间列表牌桌化视觉（B+，01:5x~02:1x，HEAD `cd65a4c`→`85ba795`，v=`1797962798361`）

- **背景/方案**：大厅进入后的房间列表原为纯文字行卡片，用户希望「做得生动形象一点，像牌桌」。评估两方向后用户选定 **B+ 牌桌质感卡片**（不 1:1 复刻真实牌桌）：A 真牌桌座位图需扩大厅广播 `seats`（`lobby.list()`/`decorateRooms`）且 360px 小屏一屏不到两桌、空座显残缺；B+ 纯前端视觉层，零数据/逻辑改动。
- **改动**：`public/app.js` 的 `roomCardHtml()` 每桌左侧渲染迷你椭圆桌布 + 四座点阵（按东南西北落位，金色=真人、灰蓝=AI、虚线空圈=空座；我参与的桌按 `mySeat` 旋转让「我」固定在下方并高亮，与真实牌桌视角一致）+ 状态药丸；`public/style.css` 加 `.room-table`/`.rt-felt`/`.rt-seat`/`.room-status-pill` 与状态差异（进行中金边发光、已封盘灰化、等下一局虚线边），颜色由主题 token `--felt/--gold` 驱动，贵酱/经典双主题自动适配，≤420px 缩至 52×42px；`index.html` 8 处资源版本 bump `1797962798361`（`public/admin.html` 仍 `1797948642194` 未动）。分组/排序/折叠/按钮 `data-*` 全部沿用。
- **验证**：`npm test` 326/0；HCX Playwright 393/360 宽 + 贵酱/经典双主题无横向溢出、`pageerror` 0，点「加入」正常进桌；生产/测试双机按三点 Git 规范 `git fetch && git reset --hard origin/main` 同步到 `85ba795` 并重启（两机原为 `a0eef4a` + 历史未提交脏改动，**`git merge --ff-only` 会因本地改动中止，必须用 `reset --hard`**，切勿 scp 直传）；公网 `https://muse.xilong9.com` Playwright 冒烟：房间卡/四座点阵渲染正常，无 pageerror。
### 2026年12月22日

#### 微信内置浏览器连不上：Cloudflare 切 DNS-only 直连源站 + 微信实测定论（22:38~23:05，已收尾）

- **根因**：手机实测定位在「手机→Cloudflare 边缘」段——CF 四个边缘 IP（104.21.59.9 / 172.67.167.100 / 两个 IPv6）TLS 握手 0.49~7.9s，10 次里 4 次直接超时（6~11s），`cfOrigin` 300~360ms；而直连 HCX `149.30.242.156:443` 5/5 成功、TLS 0.24~1.45s、回源 7~11ms。微信 XWEB 对丢包/慢握手更敏感，故反复「连接/尝试」连不上。方案 B（切 CF Full/Strict）方向不对——问题不在 CF→源站段。
- **处置**：用户在 Cloudflare 将 `muse.xilong9.com` 设为 DNS-only（灰云、作为子域名直指 `149.30.242.156`）。本机/TC/HCX 三处解析均确认为 `149.30.242.156`，AAAA 已撤销；`Server: Apache/2.4.52`、无 `cf-ray` 头，80/443 两 vhost 与原证书（`2027-03-21` 到期）无需改动。
- **验证（两轮）**：① 直连 WS 握手 10 次 9 次成功（0.47~1.56s，101 Switching Protocols）；偶发 `ConnectionRefusedError` 系密集压测触发 HCX `WEB-CONNLIMIT` 443 hashlimit（5/sec burst 15），正常打牌频率不触发。② **22:5x~23:05 用户微信内复测「能打」**：22:58:41 首页 + API 冷启动约 6s（22:58:41→47），22:58:47 建立的 WS（220.197.4.118:12301 ↔ 443 ↔ 127.0.0.1:7001）持续在线至 23:05:29（6 分 42 秒、收发队列 0/0、零重连）；直连实测 HTTPS TLS 0.25~1.35s、WS 101 握手 0.28~0.69s；`muse-games.service` 22:58 以来仅一条 `[slow] afterAction.finished 979.3ms save1=17.4`，Apache Busy 5/Idle 7。根治确认，链路盲区已消除。
- **踩坑**：压测用 `GET /ws?token=test` 认证失败后，Apache mod_proxy_wstunnel 端会残留僵死 worker（本次 ~22 个，挂 600s 超时），占满 prefork 池导致新连接被拒。用 `sudo systemctl restart apache2` 清干净（BusyWorkers 1/IdleWorkers 4）。**后续探针勿用短 token 反复打生产 WS**，应打测试实例 :7002 或用真实登录态并及时关闭。另：`muse.xilong9.com-ws.log` 的 `%D` 是**整条连接存活时长**（WS 长连接等断开才记账），不是握手耗时；日志里 630s 是早先压测连接挂到 ProxyTimeout 的记录，握手速度看 curl 的 TLS/TTFB 或连接建立时的短连接日志。

#### 微信内置浏览器连不上：方案 A 链路日志加固 + 前端弱网容错（22:0x~22:1x，HEAD `ac7f507`，v=`1797948642194`）

- **问题**：微信 XWEB 打开 `muse.xilong9.com` 慢、按钮点不动、反复「连接/尝试」连不上；普通浏览器正常。
- **排查**：页面与静态资源全 200，`/ws` 握手 101，但微信端 WS 握手后约 4 分钟静默断（21:35:08→21:39:08）且无重连；同刻 Edge 可挂 15 分钟不断。HCX 负载 0.46、Apache busy 2/idle 8、`muse-games.service` 正常，排除服务端故障。443 vhost 自 12-21 17:13 起外网零访问（CF Flexible 回源 80），WS 到底断在微信代理/CF/Apache 哪一层是盲区。
- **改动**：① HCX `muse.xilong9.com.conf`(80) 与 `-le-ssl.conf`(443) 加 `SetEnvIf Upgrade websocket is_ws` + 独立 `muse.xilong9.com-ws.log`（`%t %X %Dus xff=%{X-Forwarded-For}i ua=%{User-Agent}i upg=%{Upgrade}i conn=%{Connection}i`），`configtest` OK、reload、HTTP/1.1 握手 101 实测入日志（握手耗时 17~19ms）；② 前端 `app.js`/`style.css` 弱网容错：`PLAY_TIMEOUT_MS` 15s→10s、WS 握手 8s 超时兜底（防 XWEB CONNECTING 僵死）、断线态显示可点「重试连接」按钮立即重建 WS；版本 bump `1797948642194` 同步 admin.html。
- **验证**：npm test 326/0；两机补丁预检/备份/应用/重启；生产 verify_deploy 27/27；HCX Playwright 以微信 XWEB UA + 393×851 打测试实例 :7002，进牌桌后断线显示「连接中断，正在重连（第 1 次）重试连接」（按钮 60×20px），点重试后 ws.readyState=1、显示「已恢复连接」，pageerror 0。代码已 push `b3bb573..ac7f507`。**后续**：同日 22:38 经 CF 切 DNS-only 直连根治根因，微信内实测通过（见上条），本条容错作为弱网兜底保留，方案 B 作废。

#### 掼蛋后台宽屏竖条修复 + 信息展示增强（21:1x~21:2x，HEAD `5751ccf`/`3412311`/`b3bb573`，v=`1797945880115`）

- **问题**：用户真机反馈——宽屏下概览指标仍单列竖条（右侧有滚动条）；房间/日志卡仍露「uid 1」；登录页信息不够丰富。
- **根因**：`.ad-content { max-width:960px; margin:0 auto }` 在 flex 纵向容器里触发 shrink-to-fit，内容区被压到 180px（应 960px），卡片自然单列——非断点/缓存问题，Playwright 量取 `innerWidth=1280` 但 `contentWidth=180` 实锤。
- **改动**：① `admin.css` `.ad-content` 加 `width:100%; box-sizing:border-box` 撑满（宽屏 960px/6 列，窄屏 393px/2 列）；② 后端 `/rooms` 加 `hostName`（join users），房间卡「房主 uid N」改昵称；日志卡回退文案去 uid 改「用户#N」；③ `/logins` 前端平铺全部字段（机型/屏幕@DPR/语言/时区/平台/触摸/核心/内存/Cookie/来源页/渠道/微信/归属/IP），空字段不渲染空行。
- **验证**：npm test 326/0；两机补丁预检/备份/应用/重启；线上版本号一致、verify_deploy 27/27；HCX Playwright 宽屏 1280 实测 contentWidth 960/6 列、窄屏 393/2 列；构造全字段 login_log 记录确认 DOM 平铺「机型 Pixel 8 Pro · 屏幕 1080x2400 @2.625x · 语言 zh-CN · 时区 Asia/Shanghai · 平台 Linux armv8l · 触摸 5 · 核心 8 · 内存 12G · Cookie 开 · 来源页 … · 渠道 wechat-group」；临时 admin 与测试数据已清理。

#### 掼蛋后台窄屏响应式优化（19:5x，HEAD `f71bb0c`，v=`1797940185096`）

- **问题**：用户反馈手机窄屏下后台概览指标卡退化成单列，8 个卡一长条往下排；7 个 tab 被挤成竖排两字、顶栏三者挤一行，难看也难操作。
- **改动**：`admin.css` 指标区改 2 列紧凑网格（≥600px 仍用 auto-fit）；tab 改横向滚动 + `white-space:nowrap` 不折字；顶栏加 gap、身份不换行，≤420px 收 padding/字号；`.ad-content` 窄屏 padding 14px。纯 CSS，无 JS/后端变更。
- **验证**：bump 版本同步 admin.html 三处；两机补丁 `--check` 通过、备份后应用、重启；线上 CSS 含 `repeat(2)`/`overflow-x`/`max-width:420` 且版本号一致；verify_deploy 27/27；HCX Playwright 393px 视口截图确认 2 列指标 + tab 横滑 + 顶栏不挤；临时 admin 账号已清理。

#### 掼蛋后台右上角身份显示昵称（19:4x，HEAD `64a50ad`，v=`1797939856788`）

- **问题**：用户指出后台右上角「主人 · uid 1」显示 uid 不合适，应显示昵称。
- **改动**：`admin.js` 的 `/me` 增查 `nickname/username` 返回；前端 `ad-who` 显示「主人 · 筱埜」，uid 移到 hover title（保留追溯）；`growth.test.js`/`admin_api.test.js` 13/13 通过。
- **验证**：生产/测试补丁 `--check` 通过并重启，线上 admin.js `v=1797939856788` 含 `me.nickname`；已 push `14dcde1..64a50ad`。

#### 掼蛋后台列表标识优化：昵称代替设备ID（19:3x，HEAD `14dcde1`，v=`1797939508403`）

- **问题**：用户反馈后台「登录/设备」页把设备 ID（随机 did，看着像 UUID）当用户名显示在元信息里，不合适。
- **改动（纯前端 admin.js，两行）**：登录/设备两栏的可见文本去掉 `did xxxxx`，主标识就是昵称（原本已有）；完整 did 移到整行 `title` hover 提示（`设备ID：xxx`），保留追溯能力但不占视觉。
- **验证**：线上 admin.js `v=1797939508403` 含 `设备ID：` tooltip、`did …slice` 可见计数 0；生产/测试补丁 `--check` 通过并重启；已 push `aa30207..14dcde1`。

#### 掼蛋后台 UI 修：古风确认弹窗 + 列表可滚动（19:2x~19:3x，HEAD `aa30207`，v=`1797938639249`）

- **问题**：用户反馈后台「标测试」等操作仍弹浏览器原生 `confirm`（白底英文 Cancel/OK，跟贵酱主题不搭），且玩家 Tab 列表超出屏幕下方后无法滑动。
- **改动（纯前端 4 文件 +109 行，不动后端/DB）**：①`admin.html` 加古风弹窗 DOM（`ad-modal-mask/title/msg/cancel/ok`）+ toast；②`admin.js` 加自包含 `uiConfirm`（点遮罩/Esc=取消、确定金色实心，与牌桌同风格）、`toast`，把操作确认从原生 `confirm` 换掉、失败 `alert` 换 toast；③`admin.css` 加弹窗/ toast 样式，并把 `#ad-main` 改 flex 纵向、`body` 100vh 隐藏溢出、`.ad-content` 独立 `overflow-y:auto` 滚动，顶栏+Tab 固定；④`showMain` 的 display 由 block 改 flex 以维持布局。
- **验证**：静态文件线上校验——新版本号 `v=1797938639249`、弹窗 DOM 与 `uiConfirm` 在位、滚动样式生效、原生 `confirm(` 计数 0；verify_deploy 27/27（首跑 25/26，1 项网络抖动失败，重跑恢复）；生产/测试已重启、补丁 `--check` 预检通过、备份 `/tmp/muse-{prod,test}-ui-bak.tgz`；已 push `9fc5275..aa30207`。

#### 掼蛋增长统计 + 登录记录 + 双维身份上线（19:0x~19:1x，HEAD `9fc5275`，27/27 PASS，326/0 单测，v=`1797937724960`）

- **背景**：管理员功能上线后，用户要求把「用户增长、登录记录」纳入后台，并排除测试用户；进一步明确设备/浏览器信息要尽量丰富，并问 GPS 是否必要。参考成熟方案（Amplitude 身份缝合 / 火山增长分析三类标识 / Heap identify）定方案。
- **决策**：测试号用手动标记 `users.is_test`（不按游客一刀切，避免增长曲线归零）；身份走「浏览器设备 did + 账号 uid」双维，登录时缝合；**不采 GPS**（无地理位置依赖、H5 授权弹窗易被拒、坐标合规风险），城市级归属后续可用 IP 粗粒度推断；**不采 Canvas/WebGL 指纹**（隐私争议大、收益有限），但 UA/浏览器/OS/屏幕/时区/语言/触摸/核数/内存/Cookie 状态/referrer/微信内置等尽量丰富采集。
- **实现（games 提交 `9fc5275`，14 文件 +670 行）**：①新增 `platform/device.js`——全局中间件下发 HttpOnly `muse_did` Cookie（一年、生产 Secure、SameSite=Lax），`parseUA`/`readClientInfo` 白名单解析，`logLogin` 写登录记录 + uid↔did 映射；②`db.js` 幂等迁移——users 加 `is_test`、events 加 `did`，新表 `login_log`（23 列，含设备/浏览器/IP/渠道/is_test 快照）与 `user_devices`（uid,did 首见/末见），并按 `last_login` 回填历史一条（生产回填 1 条）；③登录入口全接 `logLogin`——密码/邮箱/游客/转正/注册，来源标 `password|email|guest|claim|register`；④`app.js` 设备采集挂 `window.museDeviceInfo`，account-ui/email-ui/admin 复用，随登录与 `app_launch` 上报；⑤`admin.js` 新增 `/stats`（累计玩家/设备、今日/7日/30日新增账号与设备、DAU、按日曲线，默认排除 is_test）、`/logins`（分页+过滤，`?all=1` 含测试号审计）、`/devices`（映射）、`/mark-test`（仅 owner，审计），玩家列表返回 is_test；⑥后台 `admin.html/js/css` 加「概览/登录/设备」三页与「标测试/取消」按钮、指标卡与纯 CSS 柱状趋势图。
- **测试**：新增 `growth.test.js` 7 例（Cookie 属性 / UA 解析 / 采集白名单 / 登录记录+映射 / stats 排除测试号 / logins 过滤 / devices+mark-test 审计）；全量 **326/0**。
- **部署**：生产与测试均 `git apply` 增量补丁（`f37a61d..9fc5275`，`--check` 预检通过，两机基线 a0eef4a 脏工作区 + 上次管理员补丁）、备份 `/tmp/muse-{prod,test}-growth-bak.tgz`、重启生效；生产迁移日志确认 is_test/did 列 + 回填 1 条；测试实例冒烟——guest 登录写 `login_log`+`user_devices`+`events.did`、Cookie 属性正确、采集到 Chrome 120/Android 13/IP/did，冒烟游客已清理；生产 `/admin.html` 新页签 HTTP 校验通过；verify_deploy **27/27**；已 push `f37a61d..9fc5275`。

#### 掼蛋管理员分级 + 房主增强上线（17:1x~17:3x，HEAD `f37a61d`，27/27 PASS，v=`1797931440371`）

- **背景**：贵酱掼蛋种子群已开始拉真人进来玩，用户要求把「管理员」功能提上日程。代码核查发现：users 表无任何角色字段，房间只有临时「房主」（hostId，能解散/封盘/改 AI），无踢人/转让/封号/公告。微信群那条「服从群管理员」是微信自带，平台不用做。
- **方案（用户逐项拍板）**：踢人/转让仅非对局态可操作（playing 服务端硬拦，中途换人破坏牌局）；管理员身份「env 定 owner + DB role 定 admin」分级（owner 不可 UI 提权，admin 由 owner 在后台增减）；独立后台页 `/admin.html`；首任 owner 用现有账号 uid=1（heart5/筱埜）。
- **实现（games 两提交 `206c36e`+`f37a61d`，16 文件 +1011 行）**：①房主增强——`Room.kickPlayer/transferHost` 非 playing 硬拦，`publicState` 下发 `hostControls`，等待阶段选座面板与牌桌座位都挂「请离/转让」按钮，复用古风 `uiConfirm` 二次确认，被踢者收 WS `kicked` 回大厅；②管理员分级——users 幂等加 `role`/`banned` 列，`auth.js` 加 `isOwner/isAdmin/isBanned/requireAdmin`，封禁即时失效（登录/email 登录/verifyToken/requireAuth 四处 + 封禁时踢在线 WS），owner 走 env `ADMIN_IDS`、admin 走 DB role；③独立后台 `/admin.html`+`admin.css`+`admin.js`（贵酱风格）——玩家列表/封禁解封/设撤管理员/房间总览/公告编辑/审计日志；④全局公告——`announcement` 表 + 公开 `/api/announcement` + 大厅公告条；⑤审计——`admin_audit` 表记录谁/何时/对谁/做了什么。
- **安全护栏**：所有 `/api/admin/*` 挂 `requireAuth+requireAdmin` 双校验、身份服务端现读不信前端自报；owner 不可封/不可改 role、不可封自己、不能给 owner 提权；封禁/请离/转让强制二次确认 + 审计日志；玩家列表不含 password_hash。
- **测试**：新增 `admin.test.js`（11 例：分级/封禁即时失效/请离转让边界/hostControls/WS 通知）+ `admin_api.test.js`（6 例：鉴权边界/封禁/增减 admin/公告/审计）；全量 319/0。
- **真机验证（WSL Playwright + chromium-1255）**：后台 owner 登录显示「主人·uid 1」、玩家列表 2 行、公告保存「已保存」、大厅公告条显示「📢 今晚八点开房…」；房主请离——弹古风框「请离玩家」+「取消/确定」、点确定后玩家回大厅并收到提示、按钮消失；转让房主——权限完整转移（玩家获解散/请离按钮、原房主失去）。全程无 pageerror。
- **踩坑（已记入 agent-lessons）**：①等待阶段座位由 `renderWaiting` 的 `.seat-pick` 渲染、不是 `renderSeats` 的 `.seat`，管理按钮两处都要挂；②`.seat-pick` 的 onclick 里 `ev.stopPropagation()` 会掐断 document 级 `.seat-op` 事件委托，必须把「点到管理按钮就 return」放在 stopPropagation **之前**。
- **部署**：补丁 `git diff 9619f24..f37a61d`（管理员增量，不含已有 modal/favicon），`git apply --check` 预检后应用到测试 `~/work/muse-games-test` 与生产 `/data/work/muse-games`（两处脏工作区 HEAD=a0eef4a）；生产 `/etc/muse-games-mail.env`（600）追加 `ADMIN_IDS=1`；两处均 `systemctl restart muse-games{,-test}.service`（本次有服务端改动+DB 迁移，必须重启）；DB 迁移幂等自动建 role/banned 列 + admin_audit/announcement 表。生产 verify_deploy **27/27**（真重启，连同以往纯静态误报也消失）；测试实例重启后 health/admin 页 200/公告接口正常。已 push `11b5295..f37a61d`（含此前 favicon/modal 三提交）。

#### 掼蛋界面修复批次：favicon + 重复头游 + 按钮晃动 + 手牌自适应 + 古风确认弹窗（HEAD `5964835`→`9619f24`）

- **背景**：这一批 5 个前端修复此前遗漏未写 changelog，本次一并补记（均为纯静态、版本号顺次 bump）。
- **内容**：①favicon 换圆形龙凤徽章（去文字、深底圆角）+ apple-touch-icon（`d3918d3`/`11b5295`）；②去掉重复头游文字 + 按钮行高度稳定防晃动（`7a35e40`）；③手牌按实际组数自适应宽度，极端 15 组不溢出可点（`5964835`）；④古风确认弹窗替换原生 `confirm`——新增 `uiConfirm` Promise 弹窗（深色渐变+金描边+中文按钮，随贵酱主题），替换退出/解散/封盘/踢设备/注销 5 处，遮罩/Esc=取消（`9619f24`）。
- **部署**：当时均补丁应用到测试+生产、版本号 bump（古风弹窗 v=`1797912777041`）、verify_deploy 26/27（唯一 FAIL 纯静态不重启预期误报）、公网真机验证弹窗外观与交互全过。

#### 压缩摘要四环境统一 + remote 插件统一 0.6.12（15:0x）

- **背景**：本机 14:4x 把压缩摘要回退 WB（TRAE 全池限流）后，用户要求另外三个环境（HCX / WSL / Windows 桌面）统一化，并升级 WSL 的 remote 插件。
- **目标值（用户拍板）**：压缩摘要模型 = `workbuddy-local/wb-credit`（对齐本机），retainRatio 0.12 不动；remote 插件统一 0.6.12。改完立即重启生效。
- **HCX**：`web/cordis.patch.yml` 两处 `summarizationProvider/Model` 从 `trae-local/trae-credit` 改 WB（备份 `.bak-compact-wb-20261222-150603`），dump-config 验证两处生效。remote 已是 0.6.12，未动。
- **WSL**：`web/cordis.patch.yml` 的 compaction-basic 段原本只配 retainRatio、摘要走默认，补两行摘要模型（备份 `.bak-compact-wb-20261222-150625`）；remote **0.6.9→0.6.12**（`dsh plugin --profile web add ds-harness-remote@0.6.12`，注意 package.json 旧声明 0.6.11 与实际装 0.6.9 不符，以实际为准）。
- **Windows 桌面**：`profiles/desktop/cordis.patch.yml`（头注释即本 profile patch 层、无同步脚本覆盖）补两行摘要模型（备份 `.bak-compact-wb-20261222-150710`）；remote 0.6.11→0.6.12——Electron 独占不能命令行装，走改 package.json + `pnpm install --ignore-scripts`（1m 无文件锁报错）+ 重启生效，package.json/node_modules/lockfile 三处一致（备份 `.bak-remote-up-20261222-151009`）。
- **重启（关键纠错）**：HCX/WSL 的 dsh 是 **systemd 服务托管**（`dsh-engine-hcx`/`dsh-engine-wsl`.service，server.state `managed=systemd`，启动器虽是 `dsh-web` 但 `DSH_WEB_NO_TMUX=1` 前台跑、不在 tmux 里），`systemctl restart` 即可——不是裸进程/tmux 那套。两台已重启验证：dump-config 生效、新 PID（HCX 3068938 / WSL 3559279）、server.state pid 与端口更新。**本机 App 直接 fork 引擎、无 systemd/tmux 那套，别混用**。Windows 桌面由用户重启 Electron App 生效（含压缩配置 + remote 0.6.12）——**15:26 用户已重启，见上一条核验，四环境全部生效闭环**。
- **后续**：重启后 HCX/WSL 端口变了，App 侧远程连接需重连；TRAE 限流解除后是否回滚摘要模型仍由用户决定，勿擅自动。
### 2026年12月21日

#### HCX 重装 DSH 0.3.0-rc.4 + DSHWS 目录 + 模型六口迁移 + Remote 授权（18:0x~18:5x）

- **背景**：12-21 快照回退把 HCX 的 `~/.dsh` 与 DSH 安装一起抹掉（`dsh` 命令不存在），用户要求装最新版 DSH、建 `~/dshws` 目录、把本机四口模型配置搬过去、DS 口 key 换 Claude Code 那把、并把 HCX 加进 DSH Go 的 Remote。
- **DSH**：`npm install -g @deepseek-ai/dsh@0.3.0-rc.4`（node24，npmmirror）。坑：SSH 断连致依赖装不全（缺 `yaml`）→ 单实例前台重装；npm bin-link 异常只生成隐藏软链 `.dsh-XXXX` → 手改 `ln -sfn ../lib/node_modules/@deepseek-ai/dsh/lib/bin.js dsh`。`dsh --version` = 0.3.0-rc.4。
- **目录（全小写）**：`~/dshws/{qlinqxd,ops,work,guijiang,guijiangshiyebu,guijiangyewu}`。DSH 默认 workspace = 启动 cwd，故在 `~/dshws` 里跑 `~/sbase/dsh-web`（tmux `-c $PWD`）。当前 `session=dshgo-web`、`cwd=/home/baiyefeng/dshws`、URL `http://127.0.0.1:33539/?token=…`、探活 303。
- **模型六口**：复制本机 `cordis.patch.yml` 到 HCX → 6 provider 全解析（opencode-go / workbuddy-local / trae-local / siliconflow / deepseek-official-tagged / deepseek-official-direct）；8 个 key 写 `~/.dsh/.credentials.yaml`（600，未回显）。**DS 口 key 换 Claude Code 的** `sk-d28e…`（Termux `~/.claude/settings.json` 的 `ANTHROPIC_AUTH_TOKEN`）→ `DEEPSEEK_API_KEY` + `DSH_DS_API_KEY` 均替换。**sf 口 baseURL 修正**：`/gw/sf` → `/gw/sf/anthropic`（否则 `/v1/messages` 404）。**client 标识**：`matex2` → `HCX`（5 处），`ses_dsh_matex2` → `ses_dsh_HCX`；网关放行 200。直测六口（wb/go/sf/ds/tr/直连）全 200。
- **Remote**：`dsh plugin --profile web add ds-harness-remote@0.6.12`；修正 patch remote 条目 name（曾误写 `V4.1 Flash · 直连` 被 Loader 跳过）与 deviceName（`PROOT`→`HCX`）。用户在 HCX DSH Web（本机 `ssh -L 13339:127.0.0.1:33539`）扫码登录同一 Google 账号 → 日志 `Client account authorized with QR login` / `Host authorized as an owned device` / `server control connection online`；`host/server-credentials.json` 已生成，host 指纹 `5185 983C 74DE`。
- **验证环境**：HCX `~/.cache/ms-playwright` 被快照清空 → 装 chromium-1223（175M）+ apt 依赖（libxkbcommon0 等）。临时脚本/截图已删，chromium 保留。
- **systemd 托管重建（20:4x 补）**：`/etc/systemd/system/dsh-engine-hcx.service` 按 WSL 单元形状 + 文档参数重建并 `enable --now`（`WorkingDirectory=/home/baiyefeng/dshws`、`DSH_WEB_NO_TMUX=1`、`DSH_REMOTE_DEVICE_NAME=HCX`、`ExecStartPost` 调 `~/sbase/dsh-state-sync`、`Restart=always/RestartSec=8/KillMode=mixed`）；停旧 tmux `dshgo-web`。验证 active/enabled、managed=systemd、cwd=dshws、303；`kill -9` → NRestarts=1 约 8s 自愈；Remote `control connection online`。**遗留清除**。

#### 掼蛋矮屏头像消失修复 + 四家对称化（17:1x~17:3x）

- **现象**：清数据后新账号打牌，牌桌三个 AI 有圆形头像，但「我自己」的头像没了。真机 CSS 探测定位：`table.css:1415` 矮屏规则 `@media (max-height:700px) and (min-height:481px) { #view-table .self-seat { display:none } }`（2026-12-19 矮屏适配时为省空间整条隐藏身份条）——MateX2 展开屏 + Edge 地址栏占用后可视高落进 481~700px，头像被整条隐藏；高屏(915px)正常。
- **修复**（games `6faf186`，4 诉求全做）：①矮屏不再整条隐藏，改紧凑版——头像缩到与三家 AI 一致的 34px（高屏 40px），隐藏「剩N张」文字（包一层 `.self-count`），保留昵称；②名次角标 `.self-rank-badge` 挂头像右上角（与 AI 的 ai-badge 同位置），矮屏隐藏文字条时头游/末游名次仍常显；③`.self-avatar` 统一三家 AI 的圆形尺寸/金圈，四家对称；④记牌器本就在手牌上方、与头像隔着 myhand 互不遮挡，压扁 summary 不额外占高。
- **验证**：测试实例经 WSL→HCX ssh -L 17002 转发 + Playwright 构造牌桌状态，高屏 40px / 矮屏 34px / 头游角标 三态全 PASS、无 pageerror；生产补丁应用后版本 bump `v=1797845306000`，公网 HTTPS 真机复测 40px/34px/头游角标全显示。verify_deploy 26/27（唯一 FAIL「服务已重启」是纯静态改动不重启的预期误报，浏览器按新版本号取新文件）。纯静态改动未重启服务。
- **部署**：测试实例 `~/work/muse-games-test`（注意不是 `~/Codebase/`）、生产 `/data/work/muse-games`；补丁 `git diff --binary HEAD -- public/{index.html,app.js,table.css}` 对齐（两处都是脏工作区，HEAD 落后）。

#### 修复掼蛋生产 WS 连不上：「等待同步」卡死（16:4x）

- **现象**：清数据后新账号首登，首页房间/排行榜/战绩一行右侧一直显示「等待同步」，刷新无效。该时间戳靠收到 WS `rooms` 回执才更新，卡住即 WS 从未连通。
- **根因**（真机 Playwright 抓 WS 帧确认）：`wss://muse.xilong9.com/ws` 握手返回 200（index.html）而非 101。两层原因——①Apache 未启用 `proxy_wstunnel` 模块，`ProxyPass /ws ws://` 不生效；②`muse.xilong9.com.conf` 里 `ProxyPass /`（第 5 行）写在 `/ws`（第 7 行）前面，Apache 按配置顺序优先匹配，`/ws` 被 `/` 吞掉。测试实例 :7002 直连不经 Apache 故一直正常，掩盖了问题。
- **修复**：`a2enmod proxy_wstunnel`；把 `/ws` 两条 ProxyPass 移到 `/` 之前（备份 `muse.xilong9.com.conf.bak-ws-20261221`）；`configtest` OK 后 `systemctl reload apache2`（优雅重载，未重启、未中断其他 vhost）。验证：直连 80 带 Upgrade 头返回 101；公网 HTTPS 真机「等待同步」→「已同步 · 16:49:38」、WS 错误为空。
- **443 遗留同日解决（17:1x）**：`muse.xilong9.com-le-ssl.conf`（443 vhost）在 12-21 快照回退中丢失、备份/tar/git 均无。本日补回：①80 vhost 加 acme 验证例外（`Alias /.well-known/acme-challenge/` + `ProxyPass ... !`，否则 CF 回源被 SPA fallback 吞掉）；②certbot webroot 签 `muse.xilong9.com` 证书（账户 d1a6fd…，有效期至 2027-03-21，自动续期已配）；③新建 443 vhost（含 SSL + `/ws` 反代 + `/` 反代，ws 规则在 `/` 之前）并 a2ensite。验证：`apache2ctl -S` 已列出 muse 443；带 SNI 直连 443 返回正确页面、WS 升级 101；公网 HTTPS 真机「已同步 · 17:13:52」无 WS 错误。此前 CF Flexible 下 HTTPS 本就正常，补 443 是为将来切 Full/Strict 做准备。

#### 掼蛋崩溃恢复收官：数据全失+代码追平+Git 三点一致性重建（15:3x~16:3x）

- **故障定性**：12-21 凌晨系统三连重启，muse.db 被重建为空库（users/matches 全 0 行），且 muse.db 不在任何备份任务里——**账号与对局数据全部不可恢复**，用户确认放弃数据。
- **代码追平**：生产落后 84 提交（停在 `ee1ad5e`），经 GitHub 同步到 `122ea84`，单测 274/0，schema 自动迁移，重启后 health ok。
- **Git 三点一致性（用户拍板架构）**：本地开发库 ⇄ GitHub（备份枢纽）⇄ HCX 生产 `/data/work/muse-games`（改纯 git checkout）+ 新建测试 `/data/work/muse-games-test`（:7002，`muse-games-test.service`，独立 db/JWT_SECRET/node_modules）。升级统一 `git fetch && git reset --hard origin/main`，禁止 scp/rsync。
- **muse.db 备份补位**：新 cron `0 4 * * *` 跑 `/data/sbase/muse_db_backup.sh`（VACUUM INTO 在线备份，保留 21 份 → `/data/backups/muse/`）。
- **缓存版本号**：`tools/bump-assets.sh` 机制复核有效，本次部署版本号三处一致；「改 public/ 必 bump」写进 host-hcx.md 部署规矩。
- 文档：`host-hcx.md` 服务表/测试隔离段/变更记录同步更新。
### 2026年12月20日

#### 掼蛋结束态文案理顺（16:5x，HEAD `122ea84`，27/27 PASS，v=`1797756874000`）

- **背景**：用户打 A 后看到「本局结束 / 开始下一局」，认为该显示「本场结束 / 开始下一场」。先查通关判定（`lobby.js:308` / `game.js:311`）：过 A = 打 A 时**头游且头游队友非末游**（up≥2：队友二游=3、三游=2、末游=1）。用户截图赢家头游但队友末游 → up=1 → 确实没通关，系统「本局结束」正确，直接改成「下一场」会误导。用户拍板方案 A：保持规则，改进文案+视觉。
- **改动**：① 顶栏 `setStatusText` 扩展 `{end,hint}`：过 A→「本场结束」（金色加粗+小字「已过 A」）；打 A 未过→「本局结束」+小字「继续打 A · 需头游且队友非末游过 A」（同样金色突出）；普通结束→灰色「本局结束」不强调。② 底栏 `setButtons('finished')` 扩展 `{highlight,nextHint}`：过 A→「开始下一场 · 从 2 打起」金色渐变按钮突出；打 A 未过→「开始下一局 · 打 A」+副标题「过 A 需头游且队友非末游」。③ 结算卡 `nextLabel` 与 VM `statusText` 同步「本场结束/下一场」措辞。④ 版本号 `1797753379000→1797756874000`。
- **验证**：真机直接调 `setStatusText`/`setButtons` 覆盖三种状态——过 A 金色字重700+按钮高亮渐变、打A未过金色+过A条件提示、普通结束灰色400无高亮；无 pageerror；生产 verify_deploy **27/27 PASS**；公网 app.js/style.css 冒烟生效。纯静态未重启服务。
- **教训**：class 加在 `#status-text` 上，CSS 选择器须写 `#status-text.status-end`；写成 `.status.status-end` 匹配不到（`.status` 在父 `#table-status` 上），首版验证字重仍 400 即此因。

#### 掼蛋新建房间画面错乱修复（15:5x，HEAD `8cb4eff`，27/27 PASS，v=`1797753379000`）

- **现象**：用户创建新房间进去后画面错乱——「我方4/对方4、第3局」、桌心竖排文字、左侧牌堆竖排、座位牌重叠。
- **根因**（真机复现确认）：① 新房间服务端返回 level=2/第1局，截图里的「4/第3局」是**上一房间牌桌状态残留**——waiting 分支 `renderTable()` 提前 return，跳过 `renderTableBody`，出牌槽/级数条/局数/本场战绩没清；② 选座面板塞在 `#last-play`（桌心 `.center` 206×104px）里，waiting 模式 CSS `.table-wrap.waiting-mode .center` 选择器匹配不到（`.center` 是 `.table-anchor` 子元素而非 `.table-wrap` 直系），面板被挤成竖条；③ 旧出牌槽残留叠加。
- **修复**（方案1+2+3+4全做）：新增 `clearTableResidue()` 在 waiting 分支/`room_created` 清空出牌槽/级数/局数/战绩/倒计时/分析/表情；HTML 新增独立 `#waiting-panel`（放 `.table-wrap` 内、`inset:0` 铺满牌桌居中，不盖底部按钮排），`renderWaiting` 改用它；waiting 下 JS 隐藏 `#table-anchor` 整层、非 waiting 恢复；`.pick-table` max-width 330→430px。
- **验证**：真机先注入旧残影（出牌槽/我方4/第3局/战绩）再创建新房——清残影后出牌槽空、级数/战绩隐藏、level 空、anchor 隐藏、选座面板 964×339 全宽、pick-table 430px、4 张座位卡、hint 横排、状态「等待开始」、无 pageerror；截图目视清爽；生产 verify_deploy **27/27 PASS**；版本号 bump `1797752194000→1797753379000`，公网冒烟生效。纯静态未重启服务。
- **教训**：clearTableResidue 清 `#status-text` 后，`setStatusText('等待开始')` 必须在清残影**之后**调用，否则状态文字被一起清掉（首版验证 status 为空即此因）。

#### 掼蛋解散房间后续局横幅残留修复（15:3x，HEAD `524d340`，27/27 PASS，v=`1797752194000`）

- **现象**：用户进首页后房间列表里「继续上次对局」的房间点不进去——该房间刚被自己解散，却仍挂在列表上。
- **根因**：续局横幅由 `my_active_room` 回执渲染，而该请求**仅在 WS onopen 时发一次**；`room_dissolved` 分支只发 `list_rooms` 刷新房间列表，漏发 `my_active_room`，横幅 DOM 残留旧房间（点它 join 必然失败）。房间列表本身由服务端 `broadcastRoomList` 正确刷新，问题只在横幅这处独立 DOM。
- **修复**：`room_dissolved` 分支开头（守卫外，确保「大厅看到横幅但没进房、房间被解散」也清）加 `renderResumeBanner(null)` 即时清横幅 + 补发 `my_active_room` 让服务端权威刷新。服务端 `activeRoomFor` 从 `this.rooms` 查，解散已 `lobby.remove`，补发必返回 null，闭环完整。
- **验证**：真机确认横幅可显示、`renderResumeBanner(null)` 后隐藏、分支含清除+补发、无 pageerror；生产 verify_deploy **27/27 PASS**；版本号 bump `1797751048000→1797752194000`，公网 app.js 冒烟生效。纯静态未重启服务。

#### 掼蛋规则/积分呈现重构（15:0x，四提交，HEAD `e92627c`，27/27 PASS，v=`1797751048000`）

- **背景/决策**：用户要求全面梳理界面操作、重构规则（含积分）呈现，参考成熟棋牌但轻量化清爽。参考 BGA UX 指南（分数/目标可访问但不常显）、Algovate/guandan、掼蛋王、斗地主 GDD。诊断四问题：规则面板只有积分+网络诊断无玩法、三套分数混称、级数弱化、酱酒元素分散。用户拍板三块全做+酒令口吻+结算按钮左右对调。方案+实施报告 `guandan/reports/ui-rules-refactor-plan-1220.md`。
- **① 规则面板（`947ce45`）**：`?` 面板重写为三张 `<details>` 折叠卡（怎么玩/牌型大小/积分说明，酒令口吻），牌型用 `.rule-chain` 徽标链分层，网络诊断降为页脚链接。零规则改动。
- **② 结算卡重排（`a36be12`）**：级数提到标题下第一行、名次分主区、酒令标注「（账户）」、本场战绩/连胜折进 details；按钮 `[复盘本局] [开始下一局]` 同行（复盘左、下一局右），「先看看牌桌」移到最下。
- **③ 母题+正名（`a0a1c34`/`e92627c`）**：夺魁局标题加朱红「印」角章呼应头像框；「本场累计」正名「本场战绩」去掉易混「分」字。
- **验证/部署**：真机全过（规则 3 卡/牌型链/网络入口、结算级数前置、账户标注、复盘331px<下一局430px同行、印章、无 pageerror）+截图目视；生产 verify_deploy **27/27 PASS**；版本号逐提交 bump 至 `1797751048000`，公网冒烟生效。纯静态未重启服务。
- **经验**：用户「按钮左右对调」要结合场景解读——原「下一局」独占主行、「复盘」在次要行，真实诉求是同排且主操作靠右，故重排为 `[复盘左][下一局右]` 而非简单交换。

#### 掼蛋徽章/积分下移对齐队友头顶 + 音效图标缩小居中（12:3x，HEAD `ff6991d`，27/27 PASS，v=`1797741488000`）

- **背景**：用户看截图反馈——① 打到几的徽章（我方/对方10）和右侧「本场累计」挂太高，顶端应和队友（上家）头顶平齐；② 音效开关图标傻大、位置不优美，希望居中、相对积分表更协调。给了 A/B/C 三方案，用户选 B（积分表正下方居中）。
- **① 对齐**：根因 `.level-strip`/`.score-strip` 用 `top:100%` 贴顶栏下沿，而上家座位因 `.table-wrap` 有 `padding-top:24px` 低 24px。引入共享变量 `--table-top-pad:24px`（`#view-table` 上），三处（容器 padding、徽章 top、积分 top）共用；短屏横屏（≤480px）块覆写为 2px，同步上移。
- **② 音效图标**：从 `top:calc(100%+88px); right:10px` 的 40×40 方块改为 28×28 低调小圆钮（emoji 15px、圆角 8px），位置 `top:calc(100% + var(--table-top-pad) + 88px); right:29px`——与积分表（宽约66px、右边界10px）成组且水平居中其正下方。
- **验证/部署**：真机坐标测量（平板横屏964×540 + 手机竖屏420×900）——徽章顶73/80、积分顶73/80、队友头顶74/81（误差≤1px），音效中心与积分中心精确重合（921/377）、音效顶贴在积分底；截图目视确认；生产 verify_deploy **27/27 PASS**；版本号 bump `1797707074000→1797741488000`，公网 table.css/style.css 冒烟生效。纯静态改动未重启服务。
- **教训**：amend 改了 commit hash（`9d101af`→`ff6991d`），测试实例已 apply 的旧补丁需先 `git apply -R` 反向撤销再 apply 新补丁，否则冲突；音效「居中」语义要先和用户确认是「屏幕居中」还是「相对积分表居中」——首版做成屏幕居中（left:50%）跑偏到队友头像下方，改为 right:29px 才与积分表成组。

#### 掼蛋顶栏精简 + 默认贵酱主题（02:5x~03:0x，HEAD `0540464`，27/27 PASS，v=`1797707074000`）

- **背景**：用户看截图反馈——① 顶栏信息过多（品牌+局数+SKU、AI摘要、状态、`?`、`信号`、`解散`、`封盘`、`退出` 挤一排）；② 希望默认就是贵酱主题。
- **① 顶栏精简**：隐藏 AI 摘要（`table-settings-mini`，档位/引擎/风格改从大厅或账户面板「设置」看，改 `renderTableSettings` 恒隐藏）；顶栏移除独立「信号」按钮，网络诊断逻辑抽成全局 `window.__museNetDiag()`，入口移入「?」规则面板（账户 rules tab 加 `#acct-netdiag` 按钮）。顶栏从 8 项降到 5 项（品牌·局数/状态/`?`/封盘/退出）。
- **② 默认主题**：`theme.js` `DEFAULT` 由 `classic`→`jiangjiu`，`index.html` 首屏内联脚本与 `<html data-theme>` 同步改（无存储时默认 jiangjiu，**老用户 localStorage 偏好照旧尊重**）。
- **验证/部署**：真机 :7002 三场景（全新/绿呢偏好/贵酱偏好）全过——主题正确、AI摘要隐藏、信号按钮移除、规则面板诊断入口可见且点击出 toast、无 pageerror；生产 verify_deploy **27/27 PASS**；版本号 bump `1797705048000→1797707074000`，公网首页与 app/account-ui/theme.js 冒烟生效。纯静态改动未重启服务。
- **教训**：游客未登录时账户面板 `renderAccount` 会因 `/api/account/me` 无 token 抛「未登录」停在加载失败态——真机验证此类面板前须先注入游客 token（`POST /api/auth/guest` 拿 token 写 `localStorage.muse_token`），否则误判「入口缺失」。

#### 掼蛋音效分级（炸弹/钢板/三连对）+ 名次标签深底亮字（02:2x~02:3x，HEAD `257528a`，27/27 PASS，v=`1797705048000`）

- **背景**：用户反馈两个问题——① 出牌有声音，但炸弹/钢板/三连对没有；② 截图里上家下家的头游/二游黄色底看不清。
- **① 音效分级**：根因 `sfxIsBomb()` 只认「4 张同点数/双王」，钢板(555666)、三连对(556677)、同花顺、5/6/8 张炸、四大天王全被当普通落牌音。改为 `sfxCardKind(cards)` 用 card 的 `rank/suit/isJoker` 字段分三类：炸弹类(4+同点/双王/四王/同花顺)→`bomb()`、大牌型(钢板=连续点数每点3张 / 三连对=3对连续)→新增 `big()`(双音叩击，比落牌重比炸弹轻)、其余→`play()`。纯前端判定不碰规则。
- **② 名次标签配色**：根因 `table.css` 的 `.rank-tag.r1/.r2` 是「金底金字/浅底金字」（r1 甚至 `background:gold;color:gold`）。改为 `html[data-theme="jiangjiu"]` 限定的深底亮字（r1 `#5a3a12`+`#ffd77a`+金边、r2 `#3a3320`+`#ffd77a`），classic 主题不变。
- **验证/部署**：单测 10/10（单/对/4张炸/6张炸/双王/四王/同花顺/钢板/三连对/顺子）；真机 :7002 音效 6/6 + 配色 computedStyle 生效 + 无 pageerror；生产 verify_deploy **27/27 PASS**；版本号 bump `1797699885008→1797705048000`，公网 sfx.js/app.js/table.css 冒烟确认生效。纯静态改动未重启服务。
- **教训**：真机验证时 `add_init_script` 注入的 `JJSfx` 桩会被页面自带的 `sfx.js` 覆盖（后者在 init script 之后加载并重新赋值 `window.JJSfx`）——桩必须在 `page.goto` 完成后再 `evaluate` 注入，否则调用全落空。

#### P50Pro 配置掼蛋 v3 引擎三，纳入集群分片（01:2x~01:4x）

- **背景**：用户要求把 P50Pro 配成和 Pixel6Pro 一样能跑 v3 引擎、需要时进集群。P50Pro 现状：aarch64 / Python 3.14.10 / `libpython3.14.so` 在位（与 Mate X2 同源），无 `~/guandan-run`。
- **部署**：建 `~/guandan-run/` → scp 本地 `/tmp/gdenv/guandan/`（39 文件 + 13M 模型）→ 从 Mate X2 Termux 推入**原始 3.14 版** bionic `.so`（NEEDED=libpython3.14.so，P50 无需像 Pixel 那样 patchelf 改 3.12）。验证 `P50_AGENT_OK True True`；`ab_worker.py` 真实推理 4 局 99s（~25 秒/局，比 Pixel 17s 慢但可用）。
- **集群接入**：`cluster.mjs --probe --nodes p50pro` 显示 P50 在线、配置 weight 0.1 与实测 0.11 吻合，无需改 `nodes.json`。四机（WSL/P6/P50/HCX）各起 8 对独立 seed 分片冒烟：WSL 6/16、P6 6/16、P50 8/16 均正常产出、格式一致（小样本波动大，重点是**四机都能正确产出**）；HCX 因 `ab_worker.py` 没拷到 `~` 未起（它本就是 conda 3.10 另一套路径，非本次目标）。
- **结论**：P50Pro 已具备 v3 引擎分片能力，需要时可直接参与；集群节点配置无需改动。**复刻要点**：Python 3.14 手机直接用 Mate X2 原始产物，只有 Python 3.12 的 Pixel 才需 patchelf 改 NEEDED 名。

#### Pixel6Pro 部署 aarch64/bionic 版掼蛋引擎成功，v3 引擎分片可用（01:1x~01:2x）

- **背景**：12-18 编译的 bionic 版 `_core.abi3.so`（存 HCX `~/gd-p6-deploy/`、Mate X2 `~/guandan-core-p6-aarch64.abi3.so`）待 SSH 恢复后部署。用户回公司、手机 SSH 已修复（见当日上条）。
- **部署**：`ssh pixel6pro_any` 通（Python 3.12.10 确认）→ 备份旧 glibc 版 `.so`（`.bak-glibc-20261220-011226`）→ 从 HCX 流式推入新 `.so`（1.4M）。验证 NEEDED 仅 `libpython3.12.so`/libdl/libm/libc（无 glibc 残留）；`P6_AGENT_OK True True`（模型加载成功）；`ab_worker.py` 真实推理 4 局 68 秒（~17 秒/局，与 WSL 相当）。详见 `pixel6pro-bionic-build-and-ssh-recovery.md` §五。
- **正解确认**：在 Mate X2 Termux（host=aarch64-linux-android）原生编译 + patchelf 把 `libpython3.14.so` 改为 `libpython3.12.so`（均 16 字符），产物一次加载成功，**全程未在 Pixel6Pro 上升级任何系统包**。
- **现状**：Pixel6Pro 现可作为掼蛋 v3 引擎的第四分片参与 A/B；HCX/Mate X2 暂存产物保留至验收稳定。

#### 掼蛋 Phase 3C：酒令分经济 + 主题化轻表情（23:2x~00:0x，HEAD `64bf8ef`，27/27 PASS，v=`1797695999896`）

- **背景**：用户逐项判断 Phase 3C backlog 三项——①每日头奖**要做货币体系**（否决纯荣誉方案：登录送分/打牌消耗/可赢可输）、②AI 隐形难度**暂缓留待办**、③轻表情**要做且必须兼容贵州酱酒主题**。经济方案用户选「押注回本不卡死」折中（保休闲性，不重度数值向）。
- **① 酒令分经济（`8dbfa4c`）**：两套积分严格隔离——对局分（零和 +3/+1/−1/−3，只算升级）与酒令分（账户余额）分字段分函数。规则：每日首次登录 +20（服务端 UTC+8 日期串判重，防改设备）、每局押 10（头游净+10/二游净0/三四净−10）、赊账下限 −50。落地：db.js 迁移 2 列、新增 `economy.js`（dailyLoginReward/settleJiuling/getJiuling）、auth.js 4 入口统一 grant、account.js + `/me/economy`、ws.js recordMatch 结算、lobby.js publicState 按本人过滤带 myJiuling、前端账户卡片+结算行主题化（jiangjiu 酒令🍶/classic 积分🎴）、economy.test.js 5 项。
- **③ 主题化轻表情（`64bf8ef`）**：6 枚固定友好表情，服务端只认 code、前端按 `data-theme` 映射 emoji（jiangjiu 加油=🏆/classic=💪，主题零规则耦合）；默认静音（接收方偏好独立键，静音≠禁发）；限流同表情 3s+每局 10 条+仅牌局进行中；气泡锚座位头像 2.4s；WS `case 'emote'` + 纯判定 `emoteAllowed`（ws.test.js 4 项）。
- **验证/部署**：单测 299/299、L0 16/16、账本自洽全绿；真机 :7002 ①6/6、③12/12 PASS（抓到并修复 `syncEmoteUI` 固定用 jj 表情、切 classic 不刷新的 bug）。补丁走 git apply 叠加（逐 hash 确认 platform 文件 == 基线才 apply，保住生产独有埋点）；生产两次 verify_deploy 均 **27/27 PASS**，重启前 roomsActive=5==suspendedRooms=5 全挂起无对局打断；公网首页 200、health ok。
- **教训**：① 改静态资源必 bump `?v=` 版本号——③ 上线后公网 app.js 被 CDN 长缓存（8 处 `?v=` 未变，grep emote=0），bump `1797669488223→1797695999896` 才生效；② force-push amend 改了 commit hash，用旧基线生成的补丁为空，需按实际内容重算基线；③ 真机断言（classic💪/jiangjiu🏆）才能抓到主题映射 bug，静态审查看不出。

#### 掼蛋 UI 布局修复：音效右上/表情并入出牌行/左右槽落牌淡入（00:3x，HEAD `effbc24`，27/27 PASS，v=`1797698470725`）

- **背景**：用户看截图反馈——底部 🔊😊 图标单独占一整行浪费空间；上下家出牌"先竖后横"怪异。
- **修复**：① 音效开关（全系统）从按钮行移到牌桌右上（topbar 内绝对定位 `top:calc(100%+88px); right:10px`，本场累计面板下方，不占行高）；② 表情并入出牌行最左（4 列 `0.72fr/1fr/1fr/1.3fr`，areas `emote hint pass play`，show-reset 两行同步）；③ 左右槽落牌动效改 `jj-card-fade`（只动 opacity），根治 `transform` 动画覆盖 `rotate(±90deg)` 导致的"竖→横"翻转，上下槽保留滑入。
- **验证/部署**：真机 :7002 **11/11 PASS**（音效右上绝对定位、表情最左、4 按钮同一行、左右槽 transform 保持旋转 matrix(0,1,-1,0)、classic 音效隐藏、无 pageerror）；生产 verify_deploy **27/27 PASS**；版本号 bump `1797695999896→1797698470725` 后公网新样式生效。纯静态改动未重启服务。
- **教训**：CSS 动画的 `transform` 会覆盖元素原有旋转——给横躺牌（rotate 90°）做动效时，改用不含 transform 的 opacity 动画，或在关键帧里带上原旋转角度。

#### 掼蛋音效首声时序修复 + 调大音量（01:0x，HEAD `411d7c6`，27/27 PASS，v=`1797699885008`）

- **背景**：用户反馈「页面打开好像没声音」。排查为设计如此（音效默认关、只在出牌/炸弹/头游响、页面打开无声），但发现首声时序隐患。
- **根因/修复**：`tone()` 原要求 `ctx.state==='running'`，而 `unlock()` 的 `resume()` 异步——首次点击时 resume 未完成，第一声被丢弃（诊断实测重载后无手势 play oscCount=0）。改为 `ctx.resume().then(()=>emit(...))` 恢复完成后再发声；音量落牌 0.13→0.22/炸弹 0.16→0.26/头游 0.10~0.11→0.16~0.18。
- **验证/部署**：真机 oscCount 0→1、音量参数正确、无 pageerror；生产 verify_deploy **27/27 PASS**；版本号 bump `1797698470725→1797699885008`，公网 sfx.js 含新参数与 `resume().then`。纯静态改动未重启服务。
### 2026年12月19日

#### 掼蛋贵州酱酒主题化 + 贵酱令四款产品呈现（15:1x~17:0x，HEAD `dd9b7b7`，25/25 PASS，v=`1797669488223`）

- **背景**：用户要求「把掼蛋做成贵州酱酒主题游戏」，先审「做了哪些/可优化/系统方案」，拍板「两者都做、每阶段确认」。查恒创云 DSH 的 `work/superb/kb/brand` 知识库确认产品口径：核心四款「贵酱令·元/亨/利/贞」（乾卦四德），另三款「习令龙」= 天窖龙/天窖喜/天窖令**不运营、不呈现**（客户口径）。
- **三提交**：`cdfa88f` 主题系统地基——新增 `theme.js`（`data-theme` 开关 + localStorage + 防闪烁内联脚本，只切视觉 token 不碰规则）、`style.css` 扩语义 token + `html[data-theme=jiangjiu]` 琥珀褐+金覆盖、高频中性色全部 token 化、登录首屏印章+wordmark+tagline「赤水河畔·以牌会友」、账户面板加主题切换；`92d44f7` 视觉补全——~40 处残留绿清零、rgba 品牌金全改 `color-mix`、4 个内联 SVG 纹样（赤水河波纹/牌桌回纹角/结算陶坛/高粱穗，仅 jiangjiu、小屏克制）、品牌资产等比压缩（logo 3199→700 宽 -66%、emblem 1257→256 -83%，总 423KB→142KB）；`8692137` 四款产品呈现——服务端 `lobby.js` 加 `JJ_SKUS`+`skuOfRoom(id)` 按房号取模派生 `themeName`（零存储/与撞号逻辑一致），登录四字方印、大厅顶栏徽记、房间列表徽标、牌桌顶栏本桌产品名，`toast()` 集中品牌包装（开席/入席/该你举杯/落牌/这杯不跟，错误/网络类一字不改、未命中原样透传）。
- **部署（踩坑 #61 正解，全程 git apply 补丁、未 scp）**：生产目录 `~/Codebase/muse-games` HEAD 停在 `471a94b` 且工作区脏（含已上线的断线感知/结算分流/埋点去重等本地态）。先逐文件比对——12 个脏文件中 6 个 hash == 本地 main（HEAD 落后的假象），另 6 个正是本会话改动文件、hash == `d273d5c`（本会话前基线，一字不差）；`server.js`/`report-funnel.mjs` 是生产独有的埋点改动（本地 main 没有，绝不能丢，已备份 `/tmp/prod-backup-1219` 后清理）。故以 `d273d5c→8692137` 生成 `--binary` 补丁（基线=生产工作区现状），生产 `git apply --check` OK → apply → hash 全部对齐 `8692137` → `node --check` 4 个 JS → 重启（重启前 roomsActive=5==suspendedRooms=5 全挂起、无进行中对局）。测试目录早先 scp 版本 hash 已全部 == `8692137`，无需再 apply。
- **verify_deploy 口径跟上**：新增 `theme.js` 后 HTML 有 7 处版本号，原脚本写死 6 资源导致 21/23（两 FAIL 均为版本号/资源数口径，非部署问题）；`dd9b7b7` 把 `theme.js` 登记进 `ASSETS`，同样 git apply 补丁同步生产，重跑 **25/25 PASS**。公网冒烟：title/版本/theme.js 加载/四字方印 display:flex 全过。
- **教训**：① 生产目录脏时先逐文件比 hash 分清「HEAD 落后的假脏」与「生产独有真改动」，再决定补丁基线，别默认 scp/pull；② 新增静态资源必须同步登记 verify_deploy 的 ASSETS，否则验证假 FAIL；③ 用户说「用 git」时别自作主张 scp。

#### 掼蛋酱酒主题化阶段二B：头像框/落牌动效/操作音（23:0x~23:1x，HEAD `810b0d5`，27/27 PASS）

- **背景**：用户看线上图后拍板「C 全做」（视觉框 + 音效一起上），补齐阶段二B（此前只做了 toast 品牌化）。
- **提交 `810b0d5`（6 文件 +228 行）**：`table.css` 加 jiangjiu 专属头像框（三家座位+自己头像金双环+右下「印」角章，纯 CSS 不改 DOM）；落牌微动效复用 `renderPlaySlots`/`renderSelfSeat` 的 `dataset.sig`，新牌落下加 `.fresh`（0.26s 滑入，320ms 移除，摊牌/空槽不触发，prefers-reduced-motion 关闭）；`showResult` 中己方头游加 `.jj-win`（陶坛浮现+金光晕）。新增 `public/sfx.js`：Web Audio 合成落牌/炸弹/头游三类短音（**零音频文件**、默认关、仅 jiangjiu、首次手势解锁 AudioContext、偏好存 `muse_guandan_sfx`）；`#btn-sfx` 静音开关（🔇/🔊，themechange 显隐）；炸弹判定仅用于选音效（4 张同点/双王），不参与规则。**红线**：只做操作音不碰社交表情音（Phase 3C 表情口径未定，不越界）。
- **部署**：`git diff --binary 2ab332f 810b0d5` 生成补丁——生产全量 apply（check OK），测试目录 `verify_deploy.mjs` 版本不同故排除、仅 apply `public/` 增量。真机 :7002 Playwright **12/12 PASS**（主题显隐/静音切换/localStorage/头像框/头游动画/classic 零影响/无 pageerror）；生产 verify_deploy **27/27 PASS**（sfx.js 登记 +2 项）；公网冒烟 sfx.js 200、app.js 含 4 处 sfx 调用。**未重启服务**——纯静态资源即时生效，roomsActive=5==suspendedRooms=5 全挂起无对局打断。
- **教训补充**：`verify_deploy`「服务已重启」项靠 commit 时间判断，git apply 场景下生产 HEAD 仍是旧 commit（471a94b），该项 PASS 依据失真；以内容层 hash/资源校验为准，此项仅作参考。

#### 掼蛋前端界面与操作审查：13 项分三阶段全项实施（11:3x~12:0x，HEAD `14e2409`，23/23 PASS，v=`1797653134098`）

- **背景**：用户要求「专管界面和操作，不管牌技，全面梳理找问题提方案」，随后拍板「都要干，一个个来」。先出审查报告 `guandan/reports/frontend-ui-ux-audit-1219.md`（梳理四视图、`setButtons` 六态矩阵、pending 锁机制；13 项问题分高4/中6/低6），再三阶段全改。
- **阶段一 `1ad5b37`（操作闭环）**：start/next/restart 纳入 `beginAction` 的 seq 队列，服务端 `ws.js` 三 action 回 `ackAction`（带 seq），删旧 `_nextPending` 5s 兜底，两处「下一局」统一走 `requestNextGame`（连点只发一次）；pass 补 `ws.readyState` 检查+超时 toast；`#table-status` 拆 `#status-text`/`#conn-status` 双子节点，7 处 `.textContent` 改 `setStatusText()`，连接态不再被重绘擦除；hint 加「分析中…」+8s 兜底；手动点牌/`selectCardsByIds` 统一 `resetPassArm()` 闭合误过牌。
- **阶段二 `dd51ecf`（布局可达性）**：顶栏 ≤430/≤360 覆盖移到 820px 块之后（原被覆盖致溢出），≤360 隐藏信号/摘要；481–700 矮屏与座位锚点统一用 `--vvh`（替代 vh/dvh 消除错位）；手牌加 tabindex/role/aria，Enter/Space 选牌、←→ 切焦、Enter 出牌/Space 不要/H 提示/Esc 关闭；账户面板移焦点+锁背景+Esc+暴露 closeAccount。
- **阶段三 `14e2409`（规范打磨）**：抽 `--gold-light`/`--disabled-opacity`、删 `.rb-pass` 重复；summary/规则按钮加大热区；比分条/级数字号上调；长昵称 ellipsis；mini 百搭角标简化单字「百」+字号 3→5px；toast 用安全区、横屏贴按钮排上方。
- **验证/交付**：单测294/契约14/L0 16/账本自洽全过；Playwright 真机逐项验证连点/网络态节点/键盘选牌/角标/字号/360·412·900×600 三视口顶栏不溢出；生产 verify_deploy 23/23（已 restart）；四提交（1ad5b37/dd51ecf/14e2409/d273d5c 文档）已 push，工作区干净。

#### 掼蛋埋点去重：修 game_start/game_finish 重复上报（10:28 CST）

- **背景**：埋点补全上线后首批真实数据发现：实际打 5 局，game_start 报 9 次、game_finish 报 6 次——服务端在补贡/抗贡/恢复等多路径广播 game_started/game_finished（ws.js 4 处），前端每收到一次就埋一次。
- **改动**：`app.js` 加 `trackRound()`——按 `roomId+roundNo` 去重并写 localStorage（`muse_tracked_rounds`），防刷新/重连重复；game_start/game_finish 两处调用改用 trackRound，旧 track 调用清零。index.html 6 处 `?v=` 升 `1797647255000`。
- **验证**：verify_deploy 23/23、node --check 通过；重启后 startedAt=10:27 CST；生产前端 JS 含全部去重代码（ALL_PASS）；真机 Playwright 注入同局两次 game_started 只上报 1 次、不同局上报 1 次（DEDUP_PASS）；测试事件/游客已清理。
- **备份**：`.bak-dedup-20261219-102641/`。
- **注**：去重是前端 localStorage 维度；若同一用户换设备/清缓存，同局可能再报一次（概率低，且去重 uid 漏斗口径不受影响）。后端 events 表不存 roomId/roundNo，故无法服务端去重。

#### 掼蛋埋点补全：白名单扩到 7 事件 + 漏斗改埋点口径（08:56 CST）

- **背景**：12-18 只埋了 app_launch 一条，漏斗其余四步靠 users/matches 反推、D1=1 看不出流失；用户要求补齐埋点并出方案后实施。
- **改动**（生产目录补丁叠加，12 个未提交功能改动保留，未 pull/覆盖）：① `server.js` 白名单从 1 扩到 7（app_launch/room_create/room_join/game_start/game_finish/first_win/d1_return）；② `app.js` 加通用 `track()`/`trackOnce()`/`trackD1IfEligible()`，6 个触发点各插 1 行（建房/4 处加入/开局/结算/首胜/D1）；③ `report-funnel.mjs` 五步优先读 events、反推留对照，新增「建房→开局/开局→完成/完成→首胜」转化率；④ index.html 6 处 `?v=` 统一升 `1797641575000`。
- **验证**：verify_deploy 23/23（含 6 处版本号一致、线上=磁盘）、node --check 全过；`sudo systemctl restart muse-games.service` 后 startedAt 更新到 08:54 CST；游客 token 发 7 事件全部落库、unknown_event 被白名单拦截，测试事件/账号已清理；生产前端 JS 含全部新埋点（只读校验 ALL_PASS）。单测账本 5 项失败是历史报告路径缺失，与本改动无关。
- **备份**：`.bak-funnel-20261219-085152/`（server.js/app.js/report-funnel.mjs/index.html）。生产目录与测试实例（:7002，独立代码目录 muse-games-test）分离，测试实例未改、仍跑旧版。
- **坑**：① `systemctl --user` 找不到 muse-games.service，它是系统级，必须 `sudo systemctl`；② verify_deploy 的「服务已重启」只看 git commit 时间，查不到未提交改动，重启后须手动核对 startedAt；③ 测试实例 :7002 跑的是另一份代码目录，验证生产埋点要看 :7001。
### 2026年12月18日

#### 掼蛋文档体系整理：建双层索引、收敛入口（20:44 CST）

- **背景**：用户反馈文档/Joplin 笔记越积越乱（本地报告 43 + 项目 reports 87 + Joplin 登记 162 条），要求整理成体系。旧 `joplin-consolidation-plan.md` 已标「⛔ 已取消」，不沿用。
- **决策**：不搞物理移动/大删除——移动会断报告互链且让 md2note 映射 key 失效（重传生成重复笔记）；历史记录全部保留（用户「留记录就留记录」）。
- **动作**：① 新建 `guandan/reports/INDEX.md` 本地总索引——43 篇报告按「权威入口 / 前端 H5 / v3 引擎与 A/B / 历史阶段稿 / 数据快照」五层分类，每篇一句话定位，校验零缺失、全覆盖；② 更新项目 `muse-games/docs/INDEX.md`（Joplin 总索引，note_id `cbe202b…`）——顶部更新时间、文档地图加 12-18 入口行（note_id 深链到收官报告）、一句话现状加 12-18 段；③ `funnel.md` 不过时删除，作为历史快照保留并在索引标「已过时，以 funnel-prod.md 为准」。
- **验证**：索引引用的 46 个文件全部存在、43 篇本地报告全部登记；Joplin 总索引已重发并同步（20:44）。

#### 掼蛋 1218 阶段归档落纸：三件事收官总报告 + 全库口径统一（20:09 CST）

- **收官报告**：新增 `guandan/reports/v3-trio-wrap-1218.md`，作为 P0 之后的下午收官唯一入口（三路调研 + 三件事 + 踩坑 + 后续注意），与 `p0-final-1218.md` 双向互链。
- **全库口径统一**：给 `p0-final-1218.md`、`v3-optimization-roadmap-1218.md`（2 处）、`v3-analysis-macro-1218.md` 的裸「AI 队伍胜率 72.1%」加统一脚注——实为 `winnerSeat != 0`（真人未拿头游 106/147），纯 AI 搭档口径 70/147=47.6%，对外表述必附。
- **Joplin 上传**：共 6 篇（收官总报告 / 优化路线图 / P0 总报告 / 其他方向调研 / 宏观分析 / 生产漏斗报告），已同步云端。

#### 掼蛋埋点漏斗：核实埋点已正常 + 修漏斗脚本口径（19:27 CST，commit e51babc）

- **背景**：三件事第 3 件。此前调研称「events 仅 24 条/去重 uid=1、漏斗近乎空」，一度以为埋点没接通。
- **核实结论（关键）**：埋点代码/接口/落库在生产**全部正常工作**——`db.js` 的 events 表、`server.js` 的 POST /api/events（白名单 app_launch、uid 从 token 取、ts 服务端时间）、`app.js` 的 trackLaunch 都在生产磁盘上；Playwright 新游客（id=173）进大厅触发上报并成功落库（`{uid:173,event:app_launch,ts,ver,channel:organic}`）。此前「漏斗空」是看了**本机旧库**（funnel.md 头部明确写库路径=/root/workspace），不是生产库。生产真实数据：23 用户、534 局、events 3 个启动 uid。埋点生效时间=2026-12-17 19:08 CST（首条 app_launch），并非今天才生效。
- **真正问题**：漏斗脚本 `report-funnel.mjs` 的「占启动」列在埋点覆盖不足时输出 766.7% 这类失真数字（启动去重 uid=3 < 累计用户=23，因为埋点生效前注册的用户不产生启动事件）。
- **改动**（commit e51babc，纯脚本零生产风险）：① 报表头部标注埋点生效时间（首条 app_launch 服务端时间）；② 覆盖不足（launches<usersTotal）时「占启动」列置 `—` 并加醒目警告，只保留可信的「占上一步」列；③ `pct()` 在 a>b 时返回 `—`。
- **真实生产漏斗**：启动 3 / 用户 23 / 开局 7 / 完成 7 / 首胜 4 / D1 1；注册→开局 30.4%、开局→完成 100%、完成→首胜 57.1%。
- **部署**：git apply 补丁到生产目录（脚本文件，未碰服务/前端资源，**无需重启、无需升版本号**）；生产目录脚本直跑验证通过，报告落 `~/Codebase/reports/funnel.md`（仓库同级未污染）。报表归档 `guandan/reports/funnel-prod.md`。
- **意义**：三件事全部收尾。确认埋点无需补代码，纠正了此前「漏斗空」的误判；漏斗报表现在诚实可用，能持续观测核心转化。

#### 掼蛋前端诚实化：v3 下隐藏无效的档位/风格选项（17:52 CST，commit e03a032）

- **背景**：用户采纳优化方向第 2 件。三路调研（probe-other-directions）已证实：前端 5 档难度 + 激进/稳健风格对默认引擎 v3 **零影响**（`V3_CAPABILITIES.styleKnobsConsumed=false`，生产 9312 手 conservative 挂 v3 零消费）——玩家调"大师"和"入门"一样强，是虚假选择。用户在"加提示/隐藏选项/只改文案"中选**隐藏无效选项**。
- **改动**（muse-games 前端，纯 UI 零决策逻辑）：① `app.js` 加 `engineAxesActive(engineId)`（v3→false，v1/v2→true）+ `window.MuseEngineAxesActive()`（对局中读 roomState.aiEngine、否则本地偏好），大厅配置摘要在 v3 下显示"统一强度；档位/风格仅对磐石/谋定生效"；② `account-ui.js` 加 `applyEngineAxesVisibility()`，v3 时隐藏账户设置页的档位块/风格块（引擎选择器保留），引擎切换 onclick 联动刷新；托管风格开关保留（对 v3 仍生效）。
- **验证**：全量 294/294；Playwright 真机（测试 :7002 + 生产 :7001）三引擎断言全过（v3 隐藏、v1/v2 显示、切回 v3 再隐藏、摘要文案正确）VERIFY_PASS；生产 verify_deploy **23/23**。
- **部署**：本地 commit e03a032 push；git apply 补丁叠加到测试/生产目录（都有未提交改动，不可整体覆盖）；前端版本号全站统一升 `1797587464000`（踩坑 #62：曾只升 JS 导致 verify 版本不一致、heredoc 转义写坏版本号，已修）。
- **意义**：消除虚假的档位/风格选择，玩家不再被误导；为将来"真档位"（需训练，用户已否）留出接口。
- **回滚**：生产目录 `git apply -R /tmp/tier-honesty.patch` + 版本号回退 + `sudo systemctl restart muse-games`。

#### 掼蛋 v3 熔断可观测性上线：health 加 v3Fuse + 决策上下文记熔断回退（17:29 CST，commit d06896c）

- **背景**：用户采纳优化方向第 1 件——先搞清"玩家是否遇到 AI 熔断降智"。此前熔断状态（fuse={failures,opens,decisions}）只是 v3.js 模块级内存变量，从不落库、不暴露、无日志，无法回答该问题。三路综合调研（probe-other-directions）将"熔断黑盒"列为第 2 优先、可观测性为低风险前置。
- **改动**（muse-games，纯观测、零决策行为变化）：① `v3.js` 加只读 `fuseSnapshot()`（累计 opens/failures/decisions/threshold/enabled），`fuseOpen()` 首次进入熔断时 opens++（仅计数，不改返回值）；熔断回退的 mv 附加 `v3Fallback:'fuse'` 标记；② `decision_context.js`/`ws.js` 把该标记写进 `meta.v3Fallback`/`meta.v3FuseOpens` 随每手落库，正常决策省略该键；③ `server.js` 的 `/api/health` 新增 `v3Fuse` 字段。
- **验证**：单测+全量 294/294（本地）/ 280（测试实例分支）、fail=0；测试实例 :7002 health 带 v3Fuse；生产 7001 用 git apply 补丁叠加（生产目录有 8 个未提交的生产功能改动，不可整体覆盖），语法检查全过、重启后封盘恢复 5/5 成功、verify_deploy **23/23**。health = `{"ok":true,...,"v3Fuse":{"failures":0,"opens":0,"decisions":0,"threshold":2,"enabled":true}}`。
- **测试分支清理**：用户确认 test-local 的 8 个未提交改动（836 行，旧测试）无用，`git checkout --` 还原到干净 HEAD 52f6922；清理前 diff 备份 `~/backup-test-worktree-20261218-171450.patch`（1790 行）留底。
- **意义**：首次能定量回答"AI 是否曾熔断降智"——巡检看 health.v3Fuse.opens，单局复盘看 decision_context.meta.v3Fallback。为是否改 worker 池化/异步化提供数据依据。
- **回滚**：生产目录 `git apply -R /tmp/observability-prod.patch` 后 `sudo systemctl restart muse-games`；补丁文件 HCX /tmp/observability-prod.patch。

#### 掼蛋 v3 方案乙二级护栏：镜像 A/B 不达标，维持关闭（16:02 CST，HCX 7101 + WSL）

- **背景**：用户放弃数据侧训练（方案甲），改走方案乙——残局持炸弹临门时强制顶牌。按"背景→问题→方案→风险→确认→动手"执行。
- **改动**（HCX `~/guandan-rl/gd_decide_server.py`，13:21 CST）：新增二级护栏 `GD_ENDGAME_BLOCK`（默认 **0 关**）——上手是对手且 oppLeft==1、队友>2张、有合法炸弹非一手走完时强制出炸弹。health 加 `endgame_block:false`。备份 `.bak-preeblock-20261218-1321`。当前生产 PID 1844454，因开关关，线上决策行为不变（seq50 仍出四张2炸弹）。
- **回归验证**（119 样本，7104关 vs 7105开）：A 类误伤=0（红线通过）；触发 13 次全为 oppLeft=1 真临门；含 525/45 原问题局。
- **镜像 A/B（双机独立 seed，重计算全在集群）**：WSL 完整 400 场 49.25%±3.53、lo95=44.4；HCX 204 场截断 49.51%、lo95=42.6。**两组一致指向持平偏负，远不达标**（门槛 lo95>50%），故按用户授权停掉 HCX（再跑满约5小时无意义）。**决定：开关维持 0，不上线**。根因：临门拦截看似精准，但这些局面本队多为既定劣势，顶牌消耗炸弹未改结果，与"B 类对手头游 29/29"一致。
- **集群**：WSL 4 核比 HCX 快近一倍（18.5s/局 vs 33s/局），已同步 guandan 包 15MB 无 torch 用 numpy+fastnet 回退；Pixel6Pro 因架构 aarch64 需编译（x86 .so 不能用），另会话升级工具链致 SSH 失联（见上条）。**隧道此前被误判为断**：实为本机 ssh 命令误加 `-o ProxyCommand=none` 禁用了 ProxyJump，去掉后 WSL/Pixel6 均可达。
- **回滚**：`cp gd_decide_server.py.bak-preeblock-20261218-1321 gd_decide_server.py` 后重启 7101（或保持现状，因开关默认关，行为与未加护栏前一致）。

#### 掼蛋 v3 决策服务加只读 /dump 端点 + 导出 P0 精确训练样本（12:56 CST，HCX 7101）

- **背景**：P0 调查（残局持炸弹不顶牌）确认是模型价值估计缺陷，走数据侧训练；但快照缺 history/played，Q 值为近似重建，训练特征不精确。详见 `guandan/reports/p0-plan-1218.md`、`p0-handoff-1218.md`。
- **改动**（HCX `~/guandan-rl/gd_decide_server.py`）：抽出 `build_game(req)` 公共函数；新增只读 `/dump` 端点，返回解析后的 history/played/last_move、encoded state、legal_moves、Q 值（仅调 `agent.evaluate`，不改决策路径）。`/decide` 行为逐字不变（seq50 仍返回四张2炸弹）。health 加 `dump:true`。备份 `.bak-predump-20261218-1256`。
- **产出**：119 个矛盾样本精确导出（Q/history/legal 全备），训练样本包 `guandan/reports/p0-train-pack.json`（537KB）；标注 A70/B高置信10/待复核39，交模型侧训练。训练后须 ≥400 对 A/B（CI 下界>50%、A 类无误伤）、仍走裸网络+GD_V3_HISTORY=1、不开 ENDGAME_FAST。
- **集群说明**：实测 WSL/P50/Pixel6 隧道均断、TC 无 guandan 环境，当前仅 HCX 具备模型+环境+数据，重计算都在 HCX 跑。
- **回滚**：`cp gd_decide_server.py.bak-predump-20261218-1256 gd_decide_server.py` 后重启 7101。

#### 掼蛋 v3 决策服务：加"一手能走完"硬兜底，修复队友握四张2却 pass 让对手头游（11:41 CST，HCX 7101）

- **背景**：用户反馈对局 match 525（09:58~10:00）队友 seat2 手里 ♠2♥2♦2♦2（四张2炸弹），seq50 上家出单张大王时 pass，随后上家顺子跑掉拿头游。用户质疑"炸弹能炸单牌为什么不走"。详见报告 `guandan/reports/v3-bomb-finish-pass-plan-1218.md`。
- **根因**：生产跑 v3（guandan-rl 模型 `guandan-medium.pt`，经 HTTP 调 HCX:7101）。重放 seq50：合法动作含 pass 和四张2炸弹（炸弹完全合法），裸网络 Q(pass)=0.92>Q(炸弹)=0.83，模型**主动选 pass**。对照实验确认：队友还有牌时一律 pass、队友走完后立刻炸——模型过度"让队友"，非规则 bug。生产 v3 决策占比约 85%，同类"手里仅一炸能一手走却 pass"共 189 例，按原打法最终队伍胜率仅 29.6%，70% 被对手抢头游。
- **改动**（HCX `~/guandan-rl/gd_decide_server.py` 的 `decide()`）：调 `agent.choose` 前检查合法动作，若存在"出牌张数==手牌总数"的一手走完动作，直接返回跳过模型；护栏=上一手是队友且队友≤2张时不抢（env `GD_FINISH_GUARD_PARTNER_N`），`GD_FINISH_GUARD=0` 可一键关。**未启用 ENDGAME_FAST**——实测 5.2~7.0s 超过 v3.js 的 6s 超时，会大量超时回退 v2。
- **验证**：上线前配对 A/B（HCX 后台，裸网络 vs 裸网络+兜底）46 副，兜底队 24 胜 52.17%±7.37%、回合胜率 50.5%，不劣化略优；护栏误伤仅 14/189。上线后生产 7101 用 seq50 真实 payload 验证返回 `[8,13,[0,1,3,3]]`（四张2炸弹），修复生效。
- **变更**：备份 `.bak-preguard-20261218-1141`；杀旧 PID 3662966、临时 7102 PID 1717116；新 PID 1763360 `setsid` 起，health 含 `"guard":true`。回滚=恢复 bak 重启或 `GD_FINISH_GUARD=0` 重启。

#### 掼蛋记牌器精简：隐藏已出完（剩0）的点数（08:5x~09:0x，HEAD `7706e0c`，23/23 PASS，v=`1797555531112`）

- **背景**：用户反馈记牌器一屏 A~2 加大小王全列、绝大多数是 0 占位，信息密度低，要求"出完了的就不要显示"。详见报告 `guandan/reports/frontend-stability-fixes-1218.md` §六·七。
- **根因/改动**（`public/app.js`）：`renderCardCounter` 对每个点数都 `byRank.set`（含 0），渲染 `filter(r=>byRank.has(r))` 只判存在不判数量，故 0 全显示。改过滤为 `(byRank.get(r)||0)>0`，出完的点数不再占位。用户截图场景从 15 档降到 A1/Q1/9×3/8×2 四档。（用户最初表述"出完了不要显示"与"只显示剩0的"自相矛盾，经确认取前者。）
- **验证/交付**：Playwright 构造剩余分布，断言 `#cc-body` 只含 A1/Q1/9(3)/8(2)、cell 数 4；单测292/契约14/L0 16/账本自洽全过；生产 verify_deploy 23/23（commit 后已 restart）；提交 `7706e0c` 已 push，报告/索引已同步。

#### 掼蛋出牌排序修复 + 领出按钮文案（08:2x~08:3x，HEAD `2a2b541`，23/23 PASS，v=`1797554079283`）

- **背景**：用户两张截图反馈：①对家出的顺子显示成 `J♠ Q♦ 10♦ 9♥ 8♣`（既非升也非降）；②领出回合按钮「不能不要」别扭。详见报告 `guandan/reports/frontend-stability-fixes-1218.md` §六·六。
- **排序根因/改动**（`public/app.js`）：出牌展示统一走 `orderedCards`→复用为**手牌**设计的 `groupHand`，其 `cardSortVal` 把级牌顶到 800；本局级牌 J，于是任何含 J 顺子里 J 顶到最前，`8 9 10 J Q` 乱成 `J Q 10 9 8`。四家+参观共用该入口，是全局 bug（用户判断"不是一家的问题"属实）。改 `orderedCards` 独立按点数降序、级牌按自身点数参与、同点数按花色；级牌仍由 miniCard「级/百搭」角标高亮。`J Q 10 9 8`→`Q J 10 9 8`，对子/王炸不受影响。
- **文案改动**：领出按钮「不能不要」→「轮到你领出」（用户从 4 候选定），点击 toast 与注释同步改写。
- **验证/交付**：Playwright 构造对家出 `J♠Q♦10♦9♥8♣`+领出态，断言展示 `Q♦ J♠ 10♦ 9♥ 8♣`（级牌角标保留）、按钮「轮到你领出」；单测292/契约14/L0 16/账本自洽全过；生产 verify_deploy 23/23（commit 后已 restart）；提交 `2a2b541` 已 push，报告/索引已同步。

#### 掼蛋移除盖住头像的名次徽章（02:0x~02:1x，HEAD `b7c9842`，23/23 PASS，v=`1797530693416`）

- **背景**：用户真机截图反馈局间三家名次数字 `1/2/3` 盖住头像图标，且与 🤖 角标重叠。详见报告 `guandan/reports/frontend-stability-fixes-1218.md` §六·五。
- **根因/改动**（`public/app.js` + `public/table.css`）：`.rank-badge`（金色圆，`top:-4px;right:-4px`）与 `.ai-badge` 同定位于头像右上角必然重叠、压住 emoji；而名次已由头像下方 `.rank-tag`（头游/二游/三游/末游）完整表达，数字圆属冗余。删掉 `seatAvatarHtml` 与 `seatBlock` 两处徽章 DOM 生成及 `.rank-badge` CSS，风险最低、名次信息零丢失。
- **验证/交付**：测试实例 :7002 构造局间态 Playwright 断言 `rank-badge=0 / ai-badge=3 / rank-tag=3`，截图确认头像右上仅剩 🤖；单测292/契约14/L0 16/账本自洽全过；生产 verify_deploy 23/23（commit 后已 restart）；提交 `b7c9842` 已 push，报告/索引已同步。部署沿用 scp 三文件到 `~/Codebase/muse-games`（生产目录工作区为未提交的 e4939e3 内容、不可直接 pull）后 restart。

#### 掼蛋结算浮层瘦身：卡片 634px→453px，一屏容纳（01:4x~01:5x，HEAD `ce60fa0`，23/23 PASS，v=`1797529822975`）

- **背景**：用户反馈打完弹出的结算界面太满太长占满屏，且浮层内「查看规则」与顶栏 `?` 重复，要求优化。详见报告 `guandan/reports/frontend-stability-fixes-1218.md` §六。
- **改动**（`public/app.js` + `public/table.css`）：删浮层内「查看规则」链接及绑定（顶栏 `?` 保留入口）；「先看看牌桌」「复盘本局」并排（`.result-minor`）；卡片 padding 22→16、名次行 42→34、累计 87→69、连胜战报压成一行、级数/按钮 margin 收紧。复盘按钮功能未动。
- **真机量测**：964×1087 视口 634→453px、412×900 视口 642→460px，带连胜战报约 480px。
- **暂缓项**：用户另报「打牌时左右头像上方黑块」，但随后「现在又没有了」；5 视口完整渲染未复现，颜色=页面底色 `--bg`，判为浏览器 paint 竞态，按用户决定先不动、等复现抓现场再修（报告 §七）。
- **验证/交付**：单测292/契约14/L0 16/账本自洽全过；生产 verify_deploy 23/23（commit 后已 restart）；提交 `ce60fa0` 已 push，工作区干净。

#### 掼蛋前端稳定性四连修：头像跳动 / 预览条 / 续局崩溃 / 左右头像错位（00:5x~01:2x，HEAD `3848546`，23/23 PASS）

- **背景**：用户连续实测反馈四个前端问题，均为线上 bug，纯 `public/` 改动（零服务端/引擎/契约）。详见报告 `guandan/reports/frontend-stability-fixes-1218.md`。
- **①头像跳动**（`3e66079`）：`renderSeats` 原每次出牌整块 `innerHTML` 重写销毁头像节点；改骨架只在换座/换局重建、平时只改 `.pcount` 文字与 class（新增 `seatAvatarHtml`/`seatCountHtml`），参观模式旧路径保留。MutationObserver 验证出牌前后头像同一 DOM 节点。
- **②预览条**（`9a4656b`）：用户嫌「已选牌型」提示条引起桌面跳动，整个删除 `#play-preview` DOM/CSS/`refreshPreview` 及调用；保留「提示」按钮分析面板。
- **③刷新续局崩溃**（`febbb4f`）：服务端 `my_active_room` 只带轻量坐标（无 seats），`handleWS` 的 `if(msg.room)` 把它当完整 room 塞进 `roomState` → `renderSeats` 读 `g.seats.find` 崩溃，致续局横幅/房间列表「没有这一局」。改判定排除 `msg.type==='my_active_room'`，`renderSeats` 加 `Array.isArray(g?.seats)` 防御。用户牌局数据完好（`room_7` 第11局快照正常），纯前端问题；注入 token + Playwright 验证修复前后 pageerror 消失。
- **④左右头像错位**（`3848546`）：用户追问「打牌时上下家头像和桌心没对齐、结算时对齐」——`align-self:center` 让左右头像随牌桌高度漂移（打牌手牌区高→cy315，结算→cy513），与固定 `top:40%` 桌心锚点（cy435）错位 198px。改 `align-self:start` + `margin-top:calc(40vh - 160px)` 锚到桌心，矮屏档覆盖 `calc(38vh - 110px)`；真机验证两态 cy=454/456（差 2px）。与①是两种独立「跳」（DOM 重建 vs CSS 漂移）。
- **验证/交付**：单测292/契约14/L0 16/账本自洽全过；生产 verify_deploy 23/23（commit 后已 restart）；终版 v=`1797528046500`，四提交已 push、工作区干净，临时 token/脚本/截图已清理。索引 `guanlan-06-reports.md` 已登记报告。
### 2026年12月17日

#### 掼蛋前端 Phase 3C 收尾：剩余三项运营增强留作待办（23:5x，HEAD `abeaf0c`，23/23 PASS）

- **背景**：第3期 3C 运营增强仅 3C-1（成就轨+连胜战报）数据现成已上线；剩余三项经只读调研均卡在产品口径未定、非技术问题。用户指示留作待办、写必要技术文档后收尾落纸。
- **交付**：新增待办技术文档 `reports/phase3c-backlog-1217.md`（`PHASE3C_BACKLOG_1217`）——记录三项目标、现状证据（file:行号）、缺口、需产品定的事与风险：每日头奖（无货币/签到字段，风险高）、AI 隐形难度（现为显式5档可见可改、需跑分，风险高）、轻表情静音（无聊天/表情/音效任何实现）。路线图 `frontend-roadmap-1217.md` 第3期标注「3C-1 已上线，余三项 backlog」，索引 `guanlan-06-reports.md` 登记该文档。未改任何线上代码，纯文档落纸。
- **验证**：纯文档提交后重启生产，`verify_deploy` **23/23 PASS**（线上代码未变，v=`1797521447672`）。文档 `abeaf0c` 已 gitpush。
- **落纸**：待办技术文档见上；三项均需先由产品定口径，再按 stepwise 立项。

#### 掼蛋前端 Phase 3C-1 成就轨+连胜战报：结算战报/账户成就轨（23:3x，HEAD `611516f`，23/23 PASS）

- **背景**：第3期第三梯队 3C 运营增强。三路只读调研四项现状：成就轨+连胜战报是唯一数据现成项（对局胜负/名次已落库、stats 已聚合）；每日头奖无任何货币字段（红线）、AI 隐形难度现为显式 5 档与"隐形"冲突、轻表情静音无聊天/表情/音效任何实现——三项各自待立项。用户拍板先做成就轨+连胜战报、一次独立上线。
- **改动**：`platform/account.js` 导出纯函数 `computeStreak`（连续头游=当前连胜、非头游清零、历史最佳）+ `computeAchievements`（9 项荣誉成就、零货币、进度封顶），`STANDING_SQL` 复用；`/me/stats` 加 `currentStreak`/`bestStreak`，新增 `/me/achievements`。前端 `app.js` 结算浮层两版注入连胜战报 `fillResultStreak`（异步 stats、破纪录标记、失败静默）；`account-ui.js` 我的战绩下加成就轨卡片（进度条/解锁计数）；新样式 `.streak-badge`/`.ach-*`。纯展示、零货币、不碰引擎/规则/DB表。未碰 P-1/P-2。
- **验证**：单测 **292/292**（+5）、契约14/14、L0 16/16、账本自洽；HCX :7002 Playwright（`/tmp/verify_phase3c.py`）结算战报 + 成就轨卡片 + 复盘按钮未破坏全过；生产 `verify_deploy` **23/23 PASS**，v=`1797521447672`。代码 `a88a839` + 文档 `611516f` 已 gitpush。
- **落纸**：报告 `reports/phase3c-achievements-1217.md`（`PHASE3C1_DONE`）；路线图第3期 3C-1 已上线、其余 3C 三项待立项。

#### 掼蛋前端 Phase 3B 断点续局增强：按账号定位/续局入口/断线感知（23:0x，HEAD `bc49473`，23/23 PASS）

- **背景**：第3期第二梯队。调研发现封盘/快照/重启恢复/重连回座已闭环，缺口只在换设备、刷新、断线三场景。用户选 B1+B2+B3，明确不做 B4 全员离线自动封盘（会冻结可由托管打完的对局、造僵尸封盘房）。
- **改动**：B1 服务端 `Lobby.activeRoomFor(userId)` 只读定位在座未结束房 + WS `my_active_room` 消息；B2 前端记忆升级 localStorage、大厅「继续上次对局」横幅（显式点击 join、paused 复用回执驱动解封）；B3 WS close 最后连接断开置 `connected=false` 广播、publicState seats 带 connected、前端离线灰点。断线只改展示态不动房间状态/定时器。未碰 P-1/P-2。
- **验证**：单测 **287/287**（+4）、契约14/14、L0 16/16；HCX :7002 Playwright（`/tmp/verify_phase3b.py`）三块全过；生产 `verify_deploy` **23/23 PASS**，v=`1797520020950`。代码 `bc49473` 已 gitpush。
- **落纸**：报告 `reports/phase3b-resume-enhance-1217.md`（`PHASE3B_DONE`）；路线图第3期剩 3C 运营增强未启动。

#### 掼蛋前端 Phase 3A 结算三分流：结算浮层加「复盘本局」（22:3x，HEAD `385023a`，23/23 PASS）

- **背景**：第三阶段（对局体系）第一梯队，两路只读调研发现历史复盘链路（落库 + `/api/matches/:id` + 浏览器回放）已完整可用，唯一缺口是结算浮层无「复盘本局」按钮且 publicState 不下发 matchId。
- **改动**：`Room.publicState()` 两分支加 `matchId`（game_finished 自带 room，协议不变）；结算浮层通关/未通关两版加「复盘本局 ›」→ `openReplay(当次 g.matchId)`，matchId 当次固定取值（next_game/restart_match 会清空）。无 matchId 不显示按钮。未碰 P-1/P-2、不新增 API。
- **验证**：单测 **283/283**（+2 条 publicState matchId 覆盖）、契约 14/14、L0 16/16；HCX :7002 Playwright（`/tmp/verify_phase3a.py`）两版浮层三按钮 + 复盘跳转全过；生产 `verify_deploy` **23/23 PASS**，v=`1797517876446`。代码 `385023a` 已 gitpush。
- **落纸**：报告 `reports/phase3a-result-replay-1217.md`（`PHASE3A_DONE`）；路线图 `frontend-roadmap-1217.md` 第3期改「进行中」并拆 3A/3B/3C；第3期剩 3B 断点续局、3C 运营增强未启动。

#### 掼蛋 AI 图标位置 + 记牌器不更新两处修复（22:0x，HEAD `71e4993`，23/23 PASS）

- **问题（用户实测截图反馈）**：① 左右两家 AI 的 🤖 图标跟在名牌后（如「独孤求败4🤖」）占横向空间；② 记牌器「剩余牌」出牌后不更新——整副牌初始化用**数字 rank**（`13-♠`），而 `myHand`/`history` 真实牌用**字符串 rank**（`'K'-♠`），减法永远匹配不上，还造出 `K-♠=-1` 幽灵键，各点数恒显示满值（8 张/王 2 张）。
- **修复（纯 public/）**：① 名牌去掉 🤖，头像右上角加 `.ai-badge`（仅 AI 显示）；② 新增 `ccRankNum()` 归一化（`J/Q/K/A`→`11/12/13/14`，数字直接用），`cardKey()` 两侧统一走数字键，已出+手牌正确扣减、随 room 广播刷新。
- bump-assets `1797513338927 → 1797515958876`。
- **验证**：单测 281/281、契约 14/14、L0 16/16、账本自洽；HCX :7002 Playwright（`/tmp/verify_two_fixes.py`）全过（徽标在头像/名牌无🤖，K=6、8=6、大王=1，再出一张 K→5）；生产 `verify_deploy` **23/23 PASS**。代码 `71e4993` 已 gitpush。

#### 掼蛋出牌预览修复：静默拉取权威牌型 + 文案不再误报「不成牌型」（21:1x，HEAD `bd6a4c7`，23/23 PASS）

- **问题（用户实测反馈）**：Phase 2 的实时预览只对 `analysis` 下发的 `playable` 比对，但 `playable` 仅点「提示」才下发、且每次换手清空。玩家不选提示直接选牌时 `_lastPlayable` 恒空 → **选任何牌都显示「尚不成牌型」**；文案还像在下合法性结论，与 Phase 1「合法性只由服务端 ack/error 判定」自相矛盾、误导性强。
- **修复（纯前端，零服务端改动）**：
  - **A 静默 analysis**：进入自己回合即在换手分支内发一次 `analysis`（每手仅一次），`_silentAnalysis` 标志让响应只更新 playable 缓存、不弹分析面板；点「提示」时清标志，保证响应仍正常弹面板。
  - **B 文案三分**：无数据→「点『提示』查看可出牌型」；有数据未命中→「不在当前可出牌型内（以出牌判定为准）」；命中→正常牌型「可出」。彻底删掉「尚不成牌型」下结论的措辞。
  - bump-assets `1797510217749 → 1797513338927`。
- **验证**：`node --check` OK；单测 **281/281**、契约 14/14、L0 16/16、账本自洽；HCX :7002 Playwright 真实浏览器（`/tmp/verify_preview_fix.py`）全过——静默请求唯一、面板不弹、三态文案正确、点提示仍弹面板。生产 7001 `verify_deploy.mjs` **23/23 PASS**，线上 v=1797513338927。
- **纪律**：纯 public/ 改动、独立 bump-assets；未碰 P-1/P-2、未跑集群跑分。代码提交 `bd6a4c7` 已 gitpush GitHub（`471a94b..bd6a4c7`）。

#### 掼蛋前端 Phase 2 操作手感：出牌预览 / 提示定位 / 记牌器 / 规则入口（20:3x，HEAD `102fa96`→`471a94b`，23/23 PASS）

- **背景**：排期 Phase 2，双路子代理只读调研后发现四项**全部无需改服务端**（Phase 1 已下发 playable、既有 history/suggestion/规则面板齐备），纯前端呈现层。用户确认「四项全做 + 预览两者结合（实时条 + playable 可点选）」。
- **① 出牌前牌型预览**：新增统一 `refreshPreview()`，选牌变化把 `selected` 与缓存的权威 `playable` 按牌 id 精确比对——命中显示「已选：牌型(N张)·可出」，未命中提示「尚不成牌型（以服务端判定为准）」但不阻止出牌；`renderAnalysis` 的 playable 列表升级为可点按钮，点击即自动选牌。合法性仍以服务端 ack/error 为唯一准绳。
- **② 提示定位**：analysis 建议旁加「点此定位」按钮；托管模拟选中也改为复用统一入口 `selectCardsByIds`（按字符串 id 映射回 myHand 原始类型，避免类型失配），`cardHTML` 加 `data-card-id`。
- **③ 可折叠记牌器**：`<details>` 面板按「2 副牌 108 张 − 已出牌(history play) − 自己手牌」算各点数剩余，内联轻量牌常量（不复用 Node ESM rules.js），折叠态重绘不弹开。
- **④ 规则入口**：牌桌顶栏「?」→ `window.openAccount('rules')`，复用账户面板既有「规则说明」tab，无新页面。
- **验证**：契约 14/14、L0 16/16、单测 **281/281**、确定性 12/12、实验账本自洽；HCX :7002 Playwright 四项全过（`/tmp/verify_phase2.py`，零 pageerror）；生产 7001 只读冒烟（未登录+mock WS，不碰 uid=7）DOM/函数/版本号齐备。
- **部署**：代码提交 `102fa96` + 文档提交 `471a94b` 均双端 commit-tree 同 hash；重启后 `verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**，线上 v=1797510217749。文档提交把 HEAD 时间推到服务启动之后，按门禁要求再重启一次服务才恢复 23/23（新踩坑：verify_deploy 用 HEAD 提交时间判「启动晚于提交」，纯文档提交也会触发）。
- **纪律**：纯 public/ 改动、独立 bump-assets；未碰 P-1/P-2、未跑集群跑分（不涉引擎决策路径）。报告 `guandan/reports/phase2-frontend-feel-1217.md`（`PHASE2_DONE`），已登记 guanlan-06 索引。

#### 掼蛋前端 Phase 1 架构地基：操作队列 + view-model + 规则单一出口 + 错误码（19:5x，HEAD `e877d83`，23/23 PASS）

- **背景**：第0期连续 UI 补丁暴露「渲染分散 + 视图层重复理解规则语义」的结构性问题。用户拍板 Phase 1 做地基，主控起两路子代理深挖 app.js 状态/渲染耦合与规则口径边界，综合出四块方案（报告 `guandan/reports/phase1-frontend-architecture-plan-1217.md`）；用户选「四块全做 + 服务端下发 playable（analysis 按需）」。
- **块1 操作队列+微型store**（修真 bug）：旧 `setButtons` 开头无条件 `clearPlayPending()`，而任何 room 广播都会 renderTable→setButtons，出牌请求后 ack 前若先来一条无关广播会**提前解锁**，15s 兜底与 seq 精确匹配全失效→可连点重复提交。改为 `beginAction/resolveAction/actionBusy` 单一入口，解锁只认 seq 匹配 ack / error / 15s 超时 / 断线四条路径；pass 纳入同一队列，actionSeq 语义统一；setButtons 不再碰 pending 锁。
- **块2 view-model**：新增纯函数 `buildTableVM(room,ui)` 产出单一 VM（挂 `window.__tableVM` 仅为验证）；`renderLastPlay` 改为只读 `vm.lastPlayView`，history 反推过牌人**按 seq 匹配、不再拿中文 label 当主键**（同 label 不同 seq 的脆弱点修复）。
- **块3 规则单一出口**：`analyzeFor`（platform/ws.js）用内核 `enumeratePlays`（P-1 锁定文件，只 import 不改）权威枚举 `playable`，压缩成 `{cards:[id],info:{type,label,power,size,bombLevel}}` 只回本人；前端 `renderAnalysis` 只读展示「可出牌型（权威）」。用户选「analysis 按需请求」而非 publicState 每次下发——零广播开销、天然保密。`analyze_turn.js` 定性为「仅复盘分析、非合法性判定」，不参与出牌主流程。
- **块4 错误码结构化**：ws.js 加 `errorCode(err)` 文案→code 映射（不动 P-2 的 game.js），ack/error 均带 `code`；前端 `isBadCardsError(code,message)` 按 code 判断「保留选中+亮重选」，中文正则仅作老服务端兜底。
- **验证**：契约 14/14、L0 16/16、npm test **280/280**（首轮 1 项 auth 时序偶发失败，单测重跑 218ms 通过、全套重跑全绿）、确定性 12/12；四块分别用 HCX :7002 Playwright 注入验证（块1 六用例含关键「room 广播不解锁」、块4 code 优先+兜底、块2 VM+同label不同seq、块3 playable 展示），零 pageerror。
- **部署**：本地 commit `e877d83` → 双端成对 commit-tree 同 hash（`git write-tree` 一致、元数据逐字相同）→ 重启前未完成对局=0、roomsActive=5==suspendedRooms=5 → restart 两服务（启动 19:58:45 晚于提交 19:53:28）→ `verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**，线上 v=1797508396936。生产 7001 真实页面只读冒烟（未登录+mock WS，不碰 uid=7）四块全过。
- **插曲**：verify_deploy 首跑用错域名 `muse.xiloong.fans`（NXDOMAIN，0/12），改用正确域名 `muse.xilong9.com`（xilong9 无第二个 o）即 23/23——同日踩坑 #57 重犯一次，域名务必回源 host-hcx.md。
- **纪律**：未碰 P-2/契约文件（纯 public/ + platform/ P-3）；未跑集群跑分（不涉引擎决策）；每块真机验证、单提交带独立版本号 bump。

#### 掼蛋 H5 交互与体系优化第0期：防误触 + 待压显式化 + 最小埋点（19:0x，HEAD `52f6922`，23/23 PASS）

- **背景**：用户要求从「用户操作界面 + 架构体系」角度优化掼蛋 H5，参考成熟棋牌/小游戏。三路子代理调研（棋牌交互 / H5 架构 / 成长体系）+ 主控读 Joplin《掼蛋AI工程》体系文档与施工红线，定全局排期五期；用户选第0期并批准 A→B→C 逐块做。
- **A 过牌二次确认**（`2b88fdf`）：已选牌时点「不出」先上膛（文案「确认不出」+ 金色 `.confirm-arm`），3.5s 内再点才真发 pass，防手滑过掉能压的牌；未选牌一次即过（熟手零摩擦）。统一复位 `resetPassArm()` 挂到改选/重绘/换手/托管/发送后 5 处；领出方拦截不被绕过。
- **B 待压目标显式化**（`fbf2cf9`）：牌型行加张数（「对子 · 2张」）；桌心三行 `.lp-who` 加 `data-lp-seat`；来源槽（lastPlay 出牌人面前的槽）加 `.is-source` 金色光晕，只加修饰类不新增节点；行动席高亮沿用现有 `.active`。验证三方位各只高亮一个、横屏不溢出。
- **C 最小埋点+漏斗**（`eda743e`+`52f6922`）：核心漏斗五步里注册/开局/完成/首胜/D1 **全部复用现成表**（users/matches/match_players/sessions + ws.js 幂等落库），只新增 `events` 表一条 `app_launch`（前端 init 进大厅即报、`?v=` 取版本、`?ch=` 取渠道、去重、fire-and-forget）；`POST /api/events` 复用 requireAuth（uid 从 token 取）+ 服务端时间戳 + 白名单 + 限长；`scripts/report-funnel.mjs` 只读聚合出 `reports/funnel.md`（已加 .gitignore）。不做 admin 页/第三方 SDK/逐手埋点。
- **验证**：npm test 全过（identify 68/68、契约 14/14、L0 16/16、experiments）；A/B 用 WSL Playwright 注入 roomState 验证（5+3 用例全过、零 pageerror）；C **改用 HCX :7002**（用户提醒 HCX 测试环境成熟，WSL 放着不动）真机验证 app_launch 写入与去重。补升资源版本号（C 改 app.js 后单独 bump）。
- **部署**：本地 4 提交 push → HCX 生产/测试双目录 fetch + `merge --ff-only`（测试目录先 `git checkout --` 丢弃 scp 残留）→ 重启前 health（生产 5==5 全挂起）→ `restart muse-games muse-games-test` → 进程启动时间 19:01:59 晚于代码提交 → `verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**，线上 v=1797505241703。
- **纪律落实**：未碰 P-2 受保护文件（纯 public/ + platform/ P-3 普通）；未跑 dsh-cluster 集群跑分（UI/埋点改动不涉引擎决策路径）；一话题一会话、阶段落纸。

#### verify_deploy 0/12 排障：域名写错而非 DNS 故障，正确域名 23/23 PASS（14:5x）

- **现象**：从 HCX 跑 `node tools/verify_deploy.mjs https://muse.xiloong.fans` 得 0/12（`Could not resolve host` / fetch failed）；内网 127.0.0.1:7001 全正常、部署无问题。用户报为「HCX 侧 DNS 解析故障」。
- **诊断（只读）**：HCX `resolv.conf` 指向 stub 127.0.0.53、systemd-resolved active、上游 8.8.8.8/8.8.4.4 均正常；`dig @223.5.5.5 muse.xiloong.fans A` 返回 **NXDOMAIN**（权威 DNSPOD，无 CNAME），8.8.8.8 同样 NXDOMAIN，119.29.29.29 不可达；`getent` 失败。
- **根因**：**域名拼错**，非 DNS 配置/CDN/代码问题。生产域名一直是 **`muse.xilong9.com`**（`xilong9`，无第二个 o；Cloudflare Flexible → 127.0.0.1:7001，见 host-hcx.md），解析到 104.21.59.9 / 172.67.167.100 正常。`xiloong.fans` 域下只有 joplin./api. 等子域，无 muse. 子域。
- **验证**：正确域名 `curl /api/health` code=200；`verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**（startedAt=2026-12-17T06:30:39Z，roomsActive=5==suspendedRooms=5）。**无任何配置变更**，纯排障结论。踩坑记入 agent-lessons #57。

#### 掼蛋钢板底色缩窄 + 歧义牌型按能否压制判定（14:3x，HEAD `eb6561d`）

- **背景**：用户看真机截图两点——①桌心「钢板」牌型的金色底色左右太长，压住上下家出牌；②上家出 333444 钢板，我出 3个8+3个9（用了2张百搭，实为 2真8+2真9+2百搭），提示「管不上这手牌」，是逻辑错误。
- **根因**：①`.lp-type` 为 `display:block` + 绝对定位 `left:0;right:0`，底色铺满 #last-play 整宽 206px。②`2连续点数各2张+2百搭` 既可组成三连对(如 778899)也可组成钢板(888999)；`identify` 对6张牌先判三连对，百搭被当补对子，`canBeat` 因牌型不同判压不过。B3 注释曾明确「44+55+2百搭判三连对」，但没覆盖压制钢板场景。
- **改动**（用户选「两张都合法，按能否压制当前牌型判定」）：`public/table.css` `.lp-type` 改 `inline-block; width:fit-content; margin:0 auto`，底色只包文字不动定位锚点。`games/guandan/identify.js` 6张牌主牌型仍按惯例判三连对（保持 AI/分析/回放口径不变），附加 `alts:[钢板候选]`（power=高点+? 本例 888999→power 9）。`games/guandan/game.js` play 校验主牌型压不过时查 `info.alts` 中能否压过上一手，命中则替换 info 存 lastPlay/seatPlays/history。`identify.test.js` +1 回归；`L0_CONTRACT.json` 两文件哈希/note 更新；`check_l0_modules.mjs` identify 计数 67→68。资源版本 `1797486695954→1797488997030`。
- **验证**：`npm test` 280 单测全过 + 契约 14/14 + L0 自检 16/16 + 实验账本自洽；端到端 play() 场景（88 99 + 2♥2百搭 压 333444钢板）返回 ok、lastPlay/history 记为钢板 power=9。WSL 真机（静态服务注入 roomState）量取：底色宽 48px（原 160px）、左右边距各 56px 居中、左槽右边139<底色左191、右槽左291>底色右239 不再被压，无 pageerror，截图 /tmp/lptype_final.png。
- **部署**：本地 commit `eb6561d` → push → 测试/生产目录 ff-only merge → 生产 restart（roomsActive=5==suspendedRooms=5，health ok，startedAt 06:30:39Z）。内网核验生产 index 版本 `v=1797488997030` 与本地磁盘一致、生产 game.js/identify.js 含新逻辑。**`verify_deploy` 本轮仍 0/12**：HCX 侧 `Could not resolve host: muse.xiloong.fans`（curl code=000），非部署内容问题；内网 127.0.0.1:7001 全部正常。**【14:5x 订正】** 并非 DNS 故障，而是域名拼错：`muse.xiloong.fans` 系 NXDOMAIN（本不存在），正确生产域名为 `muse.xilong9.com`（无第二个 o）；用正确域名补跑 `verify_deploy` **23/23 PASS**，详见本日「verify_deploy 0/12 排障」条目及踩坑 #57。

#### 掼蛋过牌行避开我出的牌 + 过牌名单只统计当前墩（13:5x，HEAD `529c339`）

- **背景**：用户看真机截图反馈两点——①桌心「不要」那行与我出的牌重叠一点；②过牌逻辑不对：我出一张→下家不要→对门要→我上手也不要时，应只显示一个「不要」，而不是转两圈把所有过牌人都挂上。
- **根因**：①过牌行 `.lp-passed top:74px`（底约 74~86）与我出牌槽 `.self-play-center top:82px` 垂直重叠约 4px。②前端 `passedNames` 遍历全部 `seatPlays[x].passed`，而服务端 `seatPlays` 只在整圈走完（`advanceSeat` allResponded）才清空、每次压牌只重置 `responders` 不清 `seatPlays`，导致压牌后的旧过牌残留、越转越积。前端实时状态 `publicState()` 不下发 `responders`，故不能直接用它过滤。
- **改动**：`public/table.css` ①`.center` 高 100→104（竖屏/窄屏同步）、过牌行 top 74→68（再上移彻底留白）；②横屏 center 58→62、过牌行 46→40。`public/app.js` `renderLastPlay` 过牌名单改为**从 history 反推**：找当前 `lastPlay` 对应那次 play 的 seq（按 seat+牌型 label 从后往前匹配），只统计 seq 大于它的 pass 事件（去重、排除出牌者本人）；找不到基准时兜底退回旧 `seatPlays` 口径。纯前端改动，不动后端协议。资源版本 `1797477369194→1797486695954`（bump 两次，中间因 amend 触发非 ff 已改回追加提交）。
- **验证**：因 HCX 反向隧道 + 生产域名 DNS 同时抖动、`verify_deploy` 与 :7002 登录验证受阻，改用 **WSL 本地真机验证**：把改动后的 `public/` 传到 WSL 起静态服务，Playwright（chromium-1255 完整路径 + `--headless=new`）加载真实前端页面注入 roomState，断言——用户场景过牌行只显示「独孤求败4…、筱楚 不要」、旧过牌「神机妙算」已清除；竖屏过牌行底 469.0 与我出牌顶 468.0（上移前重叠 1px，改后不重叠）；再压一手场景过牌行清空；横屏不重叠；无 pageerror。截图 /tmp/passline_portrait.png、/tmp/passline_final.png。逻辑单测（history 反推）本地 node 通过。
- **部署**：本地 commit `17f6e75`（主体）→ 微调改 `529c339`（ff 追加，未强推）→ push → 测试/生产目录 ff-only merge → 生产 restart（roomsActive=5==suspendedRooms=5，health ok，startedAt 05:57:18Z）。**`verify_deploy` 本轮未跑出 23/23**：HCX 侧 `Could not resolve host: muse.xiloong.fans`（curl code=000），非部署内容问题；生产服务重启成功且已合并含新版本号的 `529c339`。**【14:5x 订正】** 非 DNS 故障，是域名拼错（正确域 `muse.xilong9.com`）；正确域名下 14:5x 补跑 23/23 PASS，详见本日排障条目及踩坑 #57。

#### 掼蛋桌心提示改三行叙事 + 玩家名统一限5字（11:2x，HEAD `9017d49`，23/23 PASS）

- **背景**：用户看四方城示意图觉得中间两行"怪怪的"，要改三行、措辞要"正常化、逻辑成立"；追加"用户名称不要超过 5 个字"。给三版三行措辞对比截图（A 方位+名字 / B 叙事完整 / C 纯方位），用户选 **B**，并要求名字限 5 字。
- **改动**：`public/app.js` ①桌心提示由两行改三行，各答一个问句、层层递进——①「<名字> 出牌」(`.lp-who`+`.lp-verb`) ②牌型金色高亮 (`.lp-type`) ③「等待压牌」(`.lp-hint`)；过牌汇总仍第四行；②新增 `shortName(name, max=5)`（超出截前 5 字加省略号），应用于桌边名牌 `.pname`、自己头像条、选座、桌心提示 `.lp-who`/过牌行、结算行、积分明细，统一收口。`public/table.css` ①center 槽高 80→100（竖屏/窄屏同步），四行绝对定位 0/24/50/74；②`.lp-type` 提为独立行（block 居中、字号 14、金色高亮）；③横屏 center 44→58、三行压紧 16/34/46、self top 46→60。资源版本 `1797473286642→1797477369194`。
- **验证**：Playwright（:7002 + tester）新脚本 `verify_3line.py` 断言三行 DOM/文案、三行 y 依次递增 384/408/434、长名「独孤求败4超长名」桌心与名牌均截为「独孤求败4…」、防扇动三态 label y=384 一致；`verify_final`（center_h=100 恒定 + 徽章 + 累计分）、`verify_layout`、`verify_table_all`、`verify_table_edge` 全过；边界（横屏/带过牌行/无 lastPlay）center 高度固定、self 在其下方不重叠，无 pageerror。截图 /tmp/three_line_final.png 视觉确认。
- **部署**：本地 commit `9017d49` → push → 测试/生产目录 ff-only merge → 生产 restart（roomsActive=5==suspendedRooms=5）→ `verify_deploy` **23/23 PASS**，线上 v=1797477369194。新双隔离体系持续正常。

#### 掼蛋四方城布局：待压提示居中桌心两行 + 我出的牌移到下方对称（10:1x，HEAD `fe381d6`，23/23 PASS）

- **背景**：用户看宽屏截图反馈——对家/上家/下家出的牌排得都好，就"我"的出牌位置不合适（挤在桌心偏下、待压提示压在下面），希望提示词放中间分几行、空间够的话与我方对称形成"麻将四方城"。给方案 + 分行样式两问，用户选**按预览做** + **两行**。
- **改动**：`public/app.js` `renderLastPlay` 提示从一行拆两行——第一行「谁 出的 牌型」(`.label`)、第二行「待压」(`.lp-hint`)，`.lp-passed` 过牌汇总仍独立第三行；`public/table.css` ①`.table-anchor .center` 从「我出牌下方 top:58px/宽92%/高40」改为「桌心正中 top:0/宽206px/高80」，三行各自绝对定位（top 0/24/46，防扇动保留）；②`.self-play-center` top 28→82px 落到桌心下方我面前，与上(顶)/左(上家)/右(下家)三家四方对称；③窄屏 center 宽160、横屏 center 宽180 高44 且 self top46、两屏 `.lp-hint/.lp-passed` top 相应压缩；上/左/右三家与 108px 偏移全部不动。资源版本 `1797453537499→1797473286642`。
- **验证**：Playwright（:7002 + tester）多人出牌四向场景——四方几何对称（1100 宽：上428/左472/右460/下562、提示框居中 480..560），两行提示 DOM 与坐标正确（label 384、lp-hint 408）；`verify_final`（防扇动 label y=360 三态一致、center_h=80 恒定 + 徽章左上 + 累计分）、`verify_layout`、`verify_table_all`、`verify_table_edge` 全过；边界（横屏/带过牌行/无 lastPlay/360 窄屏）center 高度固定、self 在其下方 gap 2~4px 不重叠，无 pageerror。截图 /tmp/city_final_430.png、/tmp/four_after.png、/tmp/city_852_final.png 视觉确认四方城。
- **部署**：本地 commit `fe381d6` → push → 测试/生产目录 ff-only merge → 生产 restart（roomsActive=5==suspendedRooms=5）→ `verify_deploy` **23/23 PASS**，线上 v=1797473286642。新双隔离体系持续正常。

#### 掼蛋左右出牌槽下移对齐各家头像名牌（04:3x，HEAD `02712d1`→`abe6bd6`，23/23 PASS）

- **背景**：用户看宽屏截图反馈——下家/上家出的牌没和各自名牌对齐、整体偏上，而我出牌区上方留大片空白。复现量化（430×960）：左右槽出牌底边 y≈384，而头像顶 y=433、名牌 y=473~489，牌浮在名牌上方 70~100px；桌心到手牌区之间空约 320px。给 A/B/C 三方案，用户选 **A（只把左右槽下移 40px，不动竖排/横躺/108px 偏移安全红线）**。
- **改动**：`public/table.css` 左右槽基础规则 `top:0 → 40px`（含注释说明贴头像、保持水平错开竖排横躺）；`.reveal` 摊牌变体不改。资源版本号 `1797451050416→1797452942221`。
- **验证**：Playwright（:7002 + tester）多视口（430×960 / 393×852 / 360×780 / 852×393 横屏）量取——下移后左右牌堆底边贴住头像顶（gap −3~−18px，较原先 70~100px 空白根本改善），竖排横躺、`verify_layout`（左右槽不与对家牌重叠）、`verify_final`（防扇动三态 + 徽章左上 + 累计分）、`verify_table_all`、`verify_table_edge` 全过，无 pageerror；截图 /tmp/final_align_430.png、/tmp/land_final.png 视觉确认。
- **部署**：本地 commit `02712d1` → push → 测试/生产目录 ff-only merge → 生产 restart（roomsActive=5==suspendedRooms=5）→ `verify_deploy` 首 21/23（仅 `email-ui.js?v=1797452942221` CDN 边缘缓存 522，源站与新 query 均 200，非代码问题）→ 再升版本 `abe6bd6`（v=1797453537499）→ 重启复验 **23/23 PASS**，线上 v=1797453537499。新双隔离体系持续正常。

#### 掼蛋牌桌提示防扇动 + 徽章合并左上 + 右上角本场累计分（03:5x，HEAD `3607954`，23/23 PASS）

- **背景**：用户两点优化——①桌心「待压」提示两行位置不固定，出牌时会扇动；②双方级数徽章不要左右分开，合并到一角；用户追加「右上角显示打的分数」，澄清后确认是**每个人的本场累计分**（刚开始全 0 不显示，打过一局有分才显示）。
- **改动**（3 文件）：`public/table.css` ①`.center` 固定高 40px、两行改绝对定位（第一行恒 top:0、过牌行恒 top:22px），过牌行出现/消失不再挪动第一行，响应式覆盖也改固定高；②`.level-strip` 从 space-between 改 flex-start + gap，两枚徽章并排贴左上，`.lv-sep` 恢复显示；③新增 `.score-strip` 右上紧凑卡。`public/index.html` 加 `#score-strip`。`public/app.js` 新增 `renderScoreStrip(g)`——复用 `room.matchScores`（按座位、与结算弹窗同源）+ `relSeatName` 相对方位（我/下家/对家/上家），全 0 隐藏、有分显示四行、正绿负红、签名比对防闪烁；在 `renderTableBody` 调用。版本 `1797449515393→1797451050416`。
- **验证**：Playwright（:7002 + tester，430×900）构造三态量取——第一行 y 恒 414、`.center` 高恒 40（无过牌/有过牌/无 lastPlay 三态一致，扇动根治）；徽章 mine x=10 / rival x=81 并排左上；累计分全0时 display:none，有分显示四行「我 +6 / 下家 −2 / 对家 +3 / 上家 0」且正绿负红齐全。截图 /tmp/final_ui.png 视觉确认。旧布局脚本徽章断言同步更新后，牌桌布局 + 前几轮优化 + 结算弹窗回归全过，无 pageerror。
- **部署**：本地 commit（3 文件含 index.html，吸取上次漏提交教训）→ push → 测试目录 git merge → 生产 fetch + ff-only merge（merge 前 dirty=0）→ restart → `verify_deploy` **23/23 PASS**，线上 v=1797451050416。新双隔离体系持续正常。

#### 掼蛋牌桌布局修正：牌叠压回归修复（横排被否→恢复竖排）+ 级数徽章贴两角（03:3x，HEAD `0756958`，23/23 PASS）

- **背景**：用户新截图反馈两问题——①各家出的牌叠起来了（同花顺 5 张时右槽竖叠向上撞进对家横排牌）；②双方级数徽章单行居中浪费空间，桌面左上/右上空白。根因复盘：**问题①是上一轮我自己引入的回归**——当时把左右槽偏移从安全值 76px 收到 26px，竖叠 6 张牌高 144px 向上冲进顶部牌 x=168–262 区间（量取实证）；我最初用「横排贴边」绕过撞车，方向错了。
- **用户纠正**：横排方案不可接受——各家牌应是「从我的角度看竖排、列在自己面前」的正常视角；并确认徽章已去掉（指桌心徽章已移两角）。遂撤销横排、恢复竖排。
- **最终改动**（仅 `public/table.css`）：①左右槽恢复 `flex-direction:column` + 横躺牌旋转 ±90°，偏移回安全值 **108px / 窄屏 76px / 横屏 84px**——关键是靠**水平错开**（右槽 x=291–312 在顶部牌 x=168–262 右侧，左槽 x=118–139 在左侧）而非垂直分离避免撞车；摊牌同样恢复竖叠。②级数徽章从居中一行改为桌面**左上/右上两角**（`.level-strip` 铺满顶栏下沿、`space-between`，`.lv-sep` 隐藏），中间整行空出。③清理横排过渡期的响应式覆盖。版本 `1797446792478→1797449093375→1797449515393`。
- **验证**：Playwright（:7002 + tester，430×900）构造同花顺 5 张 + 对子 6 张 + 三同 3 张场景，量取三堆牌 bounding box 断言互不重叠、竖排特征（高>宽×2）、牌确为旋转横躺、徽章两角分列（x<50 / x>330 且 y≈63）；无 pageerror；截图 /tmp/layout_after.png 视觉确认。前几轮四项优化 + 结算弹窗回归全过。
- **部署插曲**：恢复竖排 commit 时只 `git add public/table.css`，漏提交 `bump-assets.sh` 升好的 index.html，导致首次 `verify_deploy` 22/23（线上版本落后一版）。补提交 `0756958` 后两树同步、生产重启，**23/23 PASS**。教训：bump 后提交必须把 public/index.html 一起 add。
- **新体系首秀**：本轮全程本地 commit/push → 测试目录 `git fetch + merge --ff-only`（未 scp、未 checkout 兜底），生产目录 merge 前 dirty=0，双隔离体系运转正常。

#### 掼蛋牌桌显示优化：级数徽章移出桌心 + 语义化提示 + 过牌汇总 + 剩牌警示（02:4x，HEAD `6bad214`，23/23 PASS）

- **背景**：用户截图反馈上/下家出的牌被桌心「我方10｜10对方」级数徽标挡住（只露牌角），并要求全面优化桌面显示——信息要符合逻辑、全面又简洁、一目了然，点名问「待压/谁出的啥配色区分」「每个人'不要'轮次显示是否合理」「剩牌数显示方式是否得当」。用户选 **整套一起做 + 徽章移出桌心贴顶栏**。调研确认根因：`table.css` `.level-center` z-index:2 恒压在无 z-index 的左右牌槽上，窄屏偏移从108收至76让牌压进徽章范围；服务端 `game.js` `seatPlays` 每墩走完才 `={}` 清空，故本墩未结束时各家「不要」是有效响应，但常驻各家面前易误读为「轮到他」。
- **改动**（3 文件，只动牌桌 UI，不碰出牌/计分/服务端）：`public/index.html` 级数徽章从 `.table-anchor .level-center` 移到顶栏下方新增 `.level-strip` 独立细条，`.center` 高度 18→34px 容纳过牌行；`public/app.js` 三渲染函数（含参观 `renderWatchPlays`）不再在各家面前显示「不要」，改为 `renderLastPlay` 桌心一行过牌汇总（「X、Y 不要」），待压提示拆语义类 `lp-who/lp-verb/lp-type/lp-hint`，`seatBlock`/`renderSelfSeat` 剩牌数按 ≤5 红 / ≤10 金分级；`public/table.css` 左右牌槽 z-index:3 + 偏移收到 `50%+26px`（窄屏24px）紧贴桌心不再被挡，删旧 `.level-center` 样式与响应式规则。版本 `1797444023760 → 1797446792478`（index.html 另含徽章结构位移）。
- **验证**：`node --check`、npm test 全过；Playwright（:7002 + tester）构造结束前牌桌（430×900 竖屏）断言四项：①徽章在 level-strip 不在 anchor、牌槽 z-index≥3、左右各2张牌且与级数条不重叠 ②待压语义类齐全且文案正确 ③桌心过牌汇总含「独孤求败4 不要」且四槽无「不要」 ④4 张座位出现 danger 红警示、18 张座位无警示；无 pageerror。边界场景（无 lastPlay 显示「等待出牌」、参观视角单张牌）另测通过。截图 /tmp/table_all.png 视觉确认牌完整显示、桌心清爽。
- **部署**：本地 commit `6bad214` → push → HCX fetch + `merge --ff-only` → `sudo systemctl restart muse-games`（重启前 roomsActive=5==suspendedRooms=5）→ `verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**，线上版本 v=1797446792478。注：生产目录仍有前次 scp 残留未提交改动，先 `git checkout --` 丢弃后再 ff-only 合并成功。
- **方向备忘**：用户希望桌面信息「符合逻辑、全面又简洁、一目了然」，本轮按四层信息架构落地（桌心=本墩焦点、各家面前=本墩出牌、座位=身份+余牌+轮次态、底部=手牌+倒计时/建议）；后续若继续优化，可考虑轮次归属更强化（当前权威信号为顶栏状态 + 当前出牌者头像金边）。

#### 掼蛋结算弹窗减负：规则移入账户页 + 累计两列 + 删历史总分（02:0x，HEAD `9bb7509`，23/23 PASS）

- **背景**：上一轮已全量去筹码（HEAD 9343a2c，弹窗只剩「分」）。本轮继续给结算弹窗减负，只动这一处 UI，不碰积分/筹码计算、复盘、服务逻辑。用户征询「规则放账户 Tab 还是怎样」——给 A/B/C 三选项后用户明确选 **B（移到账户页「规则说明」Tab，弹窗留入口）**。
- **改动**（5 文件）：`public/app.js` 弹窗规则小字换成「查看规则 ›」按钮（点击 `openAccount('rules')`）、`fillResultTotals` 删掉异步 `/api/rankings` 的「历史总分」块及注释、本场累计套 `.result-total-grid`；`public/account-ui.js` 账户面板新增「规则说明」Tab（头游+3/二游+1/三游−1/末游−3 零和），`openAccount(tab)`/`renderAccount(initTab)` 支持直接定位；`public/table.css`/`style.css` 加入口与两列样式（`grid-template-columns: repeat(2,minmax(0,1fr))`，`nowrap`+省略号保证窄卡片不换行不横滚）。`bump-assets.sh` 版本 `1797443044095 → 1797444023760`（index.html 只变版本号）。
- **验证**：`node --check`、npm test 全过；Playwright（:7002 + tester）构造结束房间调 `showResult`，断言①规则入口文案且无旧小字 ②累计两列 129px×2、无横滚、nowrap ③无「历史总分」④四名次/分数/级数条/两按钮均在 ⑤点入口跳账户规则 Tab 并激活，全过、无 pageerror，截图存 /tmp（卡片 380×780 竖屏确认）；反向对照临时换回旧 app.js，脚本正确判失败（有旧 legend、无入口、无 grid），随即恢复新版并重跑正向全过。全程只打 :7002，未碰 7001/公网真实账号。
- **部署**：本地 commit `9bb7509` → push → HCX `~/Codebase/muse-games` fetch + `merge --ff-only` → `sudo systemctl restart muse-games`（重启前 health roomsActive=5==suspendedRooms=5，全挂起无进行中对局）→ `verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**，线上版本 v=1797444023760。注：生产目录此前留有 scp 同步的未提交改动导致 merge 被拒，先 `git checkout --` 丢弃（内容已在 origin/main）再 ff-only 合并成功。
- **用户规则方案**：选 **B**——规则移入账户页「规则说明」Tab，弹窗仅留「查看规则 ›」入口。

#### 掼蛋全量移除筹码概念（01:4x，HEAD `9343a3c`，23/23 PASS）

- **背景**：用户宽屏截图反馈一局结束结算弹窗内容太多（本局积分+本场累计+历史总分+队伍级数+按钮叠加），考虑整体去掉筹码概念。确认筹码无任何独立机制/账户/存储，仅为积分 ×10 的展示换算，逻辑风险为零。
- **改动**（4 文件，仅展示层）：`public/app.js` 结算行去「收/付 N 筹码」小字、legend 去「筹码 = 积分 ×10」、本场累计由「+N 分 · +N 筹码」改为「+N 分」、牌桌座位与自己头像的累计筹码徽标删除、场次列表筹码改积分；`scoring.js` 注释去筹码措辞；`table.css` 删 `.rchip`/`.match-score` 死样式；积分规则（+3/+1/−1/−3 零和）完全不动。`bump-assets.sh` 版本 `1797441510576 → 1797443044095`。
- **验证**：`npm test` 全过；Playwright（:7002 + tester）构造结束房间调 `showResult` 检查弹窗无筹码/兑付文案且积分完整、页面 body 无筹码字样；反向对照（旧 app.js 含 6 处筹码）同脚本立即 FAIL「结算弹窗含筹码」，证明有效，已恢复新版。
- **部署**：本地 commit `9343a3c` → push → HCX `~/Codebase/muse-games` fetch + `merge --ff-only` → `sudo systemctl restart muse-games`（5 挂起房间、无进行中对局）→ `verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**，线上 HEAD=9343a3c、版本 v=1797443044095。

#### 掼蛋复盘页出牌槽牌序修复（01:2x，HEAD `8651b99`，23/23 PASS）

- **背景**：复盘/回放页四向出牌槽里各家出的牌是原始点选/引擎顺序、散乱；实时牌桌四向槽已用 `orderedCards()` 理顺，两者不一致。基线本地与生产 HEAD 均 `2a7a6a2`（零和积分+筹码刚上线）。
- **改动**（仅此一项，不夹带）：`public/replay-board.js` 出牌槽渲染由 `for (const c of slot.cards)` 改为 `sortCards(slot.cards, level)`；在文件内加同源排序函数（`cardSortVal`/`suitSortVal`/`sortCards`，规则与 `replay-core.js`/`app.js` 一致：点数降序、同点按 ♠♥♣♦、红桃级牌置顶、王最大）。未动 `miniCard`/`groupHand`/共享规则。`bash tools/bump-assets.sh` 升资源版本 `1797441253531 → 1797441510576`。
- **验证**：`npm test` 全过；Playwright（HCX lsp 环境，测试实例 :7002 + tester 账号 id=148、对局 71/99 步）遍历 199 个出牌槽、432 张牌，DOM 展示顺序与期望排序 **0 处不一致**；反向对照（临时换回旧代码）同脚本立刻报四家多处错序，证明验证有效，随后恢复修复版。全程只打 :7002，未碰 7001/公网真实账号。
- **部署**：本地 commit `8651b99` → `git push origin main` → HCX `~/Codebase/muse-games` `git fetch` + `merge --ff-only` → `sudo systemctl restart muse-games`（重启窗口 6 个挂起房间、无进行中对局）→ `verify_deploy.mjs https://muse.xilong9.com` **23/23 PASS**，线上 HEAD=8651b99、版本 v=1797441510576。
- **注**：HCX 生产(7001)与测试(7002)共用 `~/Codebase/muse-games` 目录，仅 `DB_PATH` 隔离；Playwright 阶段只改静态文件、未重启生产，生产新代码随本次 merge+重启才生效。
### 2026年12月16日

#### 掼蛋 v3 潜渊阶段2：把对局历史喂给 RL，`GD_V3_HISTORY` 采纳为默认开并部署（13:4x，HEAD `2de4d10`，23/23 PASS）

- **背景**：v3 潜渊（guandan-rl 学习型引擎，已挂在 HCX `gd-decide.service` :7101）上线后首次 400 对 A/B 为 44.8% 显著负向。只读核实根因：数据源 `game.history` 完整，但 node 侧 `gameToPayload` 只发 4 字段、Python 服务每请求 `set_view` 把 played/history 清零、Rust 侧 `g.played=[[0;54];4]` + `history.clear()`，模型只看到「空历史」。
- **改动**（三层，均已落仓库 `muse-games`）：① HCX `~/guandan-rl/src/py.rs` 的 `set_view` 追加 5 个可选参数（`history`/`played`/`last_player`/`passes`/`finished`，缺省 None=旧清零语义）→ `maturin build --release` 重编 `_core`（1m08s）+ `pip install --no-deps --force-reinstall` + 重启 `gd-decide.service`；② `tools/gd_decide_server.py` 透传（`history` 客户端发 `[seat,[card_type]]`，服务端 `_core.classify_cards` 反推 `(kind,key)`）；③ `engines/v3.js` 的 `gameToPayload` 关时逐字节等价、开时追加 5 字段。flag `GD_V3_HISTORY`（`resolveV3History`），**用户拍板采纳后判据为 `env.GD_V3_HISTORY !== '0'`（默认开，`=0` 显式关）**。
- **A/B**：集群（dsh-cluster 新任务 `v3ab`，WSL/TC/Win 三节点直连 HCX:7101）400 局 tier5 `v3@v1` 配对镜像 = **92.3%（369:31）**，err=0，CI[89.6,94.9]，z=16.90 p≈0；分片 25×16 全覆盖无重叠；自检空对照 v1@v1 45.0%、归属镜像 v1@v3 0%（6 局）互补；空历史基线 44.8% → 带历史 +47.5pp。
- **上线**：提交 `d955c02` → `dd58fcc` → `2de4d10`（默认开）→ `gitpush` → HCX `~/Codebase/muse-games` `bash deploy.sh` → 公网 **23/23 PASS**，`startedAt=2026-12-16T05:44:26Z` 晚于提交，线上 `resolveV3History` 已是 `!== '0'`；7001、7101 两服务健康。
- **文档收尾（13:5x）**：提交 `9f083aa` 同步 7 篇工程文档 + 2 份报告（HEAD/计数/账本 45 条 40 flag/三轴状态/平台手册新增 §七点五 v3 决策服务运维），Joplin 发布 2 篇新笔记 + 8 篇更新（`ssh tc "joplin sync"`）；生产机 `deploy.sh` 拉到 `9f083aa` 23/23 PASS（`startedAt=05:59:31Z`）。
- **遗留**：`py.rs` 二次 fork 只有 `.bak-s1` 备份无 git 分支；`HIST_LEN=128`/`hist_len=96` 截断 node 侧未裁剪；A/B 仅在 tier5、对手仅 v1（对 v2 未测）；默认引擎仍是 v1（engineDefault 不变）。详见 `muse-games/reports/v3-stage2-history-1216.md` / `v3-stage2-ab-result-1216.md`。

#### 掼蛋 v3 遗留清欠：fork 固化 + HIST_LEN 量化关闭 + 集群 ab 管线三修（14:2x~18:0x）

- **① Rust fork 固化**：HCX `~/guandan-rl` 上 `git checkout -b muse-patch`，把工作区 38+/6- 的 `set_view` 补丁提交为 `53f9534`、tag `muse-patch-1216`；导出 `git diff e1a27d8..muse-patch` 落 `muse-games/tools/patches/guandan-rl-setview-stage2.patch`（+README 升级/重编流程），提交 `19e72f1`。备份链 `.bak` / `.bak-s1` 仅作考古，权威是 git 分支。
- **② HIST_LEN 截断疑虑关闭**：只读探针（生产库 `match_actions` 重建 buildHistory 口径）统计 403 局 / 18,311 决策点——决策点历史条数 max=61、p99=51，per-match play 条目 max=62，**0 局超 96/128**；且训练侧同右对齐 96 窗，截断即正确行为，无需 node 侧裁剪。结论落 `reports/v3-stage2-history-1216.md`，提交 `aa3920d`。
- **③ dsh-cluster ab 管线三修**（仓库 `/root/workspace/dsh-cluster`）：跑 v3@v2 400 局 A/B 时暴露三个静默失败——(a) `runAB` 是唯一没挂 `startPoolKeeper` 的管线，节点 SSH 一断就永久退出、剩余段静默放弃（`fce98f6` 补 keeper + `node.dead/revive` 记账）；(b) `task.end` 无论跑满与否都记 `status=ok`，日志写「400 局」实际只跑 96 局（`fce98f6` 加 `incomplete` status + 缺局醒目提示 + `shard.giveup` 记账）；(c) `loadResume` 只按 `node|attempt` FIFO 配对 shard.start/done，同一节点同一 attempt 多段时完成顺序≠派发顺序，配错 start → resume 反复跑重复段、漏补真缺口（`c57401f` 改优先用 worker 自报的 `result.start`，并让新 `shard.done` 顶层带 start/count）。
- **A/B 结果**：v3@v2 小样本自检 12 局 83.3% + 归属镜像 8 局 12.5%（互补、归属正确）；400 局正式跑因 SSH 抖动多轮 resume，修复三 bug 后跑满 **400/400 局 = 90.5%（362:38）**，err=0，95%CI[87.6,93.4]，z=16.20 p≈5e-59。强度链 **v3>v2>v1**（v3 vs v1 92.3% / vs v2 90.5%）。报告 `muse-games/reports/v3-stage2-ab-vs-v2-1216.md`（提交 `7f7e8d0`，部署 22/23——纯文档批次不重启，唯一 FAIL 是进程启动时间早于文档提交的预期口径，两服务健康）。
- **④ 切 v3 为默认引擎（19:2x，HEAD `b941e5d`→`0a68d34`，23/23 PASS）**：用户拍板（强度链 v3>v2>v1 齐全、同机无网络依赖、兜底链完整）。`DEFAULT_ENGINE=v3` + 前端新用户默认 v3（老用户 localStorage 保持）+ Room 默认 v3；安全兜底（sanitizeEngineId/ws.js 决策回退/MuseEngines.set 非法回退）仍 v1 不变。L0 契约 index.js 哈希同步 `e1203cc7`；`v3.js` 的 worker 加 `unref()` 修复测试挂起；测试显式 v1 隔离引擎；资源 bump `1797420187125`。线上 `engineDefault:"v3"`、23/23、e2e 6/6（经隧道）。**踩坑**：调用 deploy.sh 前别先手动 merge——否则 `LOCAL==REMOTE` 跳过重启，只剩健康旧进程（首次 22/23 即此因；正确是直接 deploy.sh 自 fetch+merge+restart）。报告 `muse-games/reports/v3-default-engine-1216.md`。
### 2026年12月13日

#### 掼蛋引擎现状全景落纸（21:0x，1e87ea3，部署 23/23 PASS）——新会话入口

- **变更**：用户问「底座是否就绪 / 生产是否最优 / 下一步死磕引擎」，核查后确认三点：①主控=本机（知识/决策权威，战略层唯一写入；执行层对象自治；HCX 是并列宿主）；②底座 L0 收官、L1-4_VERIFY_DONE、v2 干净底座，工程就绪但棋力非顶；③生产 HEAD=94bfe82 与本机一致、DIRTY/UNPULL=0、进程启动晚于提交、health 200、版本 v=1797144650995——**同步且健康，但非最优**（预算钩子未开、世界数 12 是止血值，两项待决非 bug）。
- **成果**：新增 `reports/engine-landscape-1213.md`（104 行）——汇总 ABCD 路线图（A 完成 / B 收口 / C 卡治理红线未开始 / D 排最后）、B 五旋钮判定表、v2 模块盘点摘要、下一步起点建议。**核心结论：下一步硬骨头是 C 阶段「风格进 rollout」，先要总控拍板 rollout 中立性红线，再谈代码。**
- **上线**：本机 gitpush `94bfe82..1e87ea3`（说明文档报告，无运行时代码改动）；HCX `deploy.sh` → 公网 **23/23 PASS**（startedAt=2026-12-13T13:05:52Z）。
- **交接**：按「一个话题一个会话」纪律，引擎死磕另开新会话，入口先读该报告 + `reports/mcts-roadmap-abcd-1213.md`。

#### 掼蛋 AI 提速 P1-D：世界数 A/B 跑满 400 对，判定 inconclusive（20:1x，e815ecd→0b5c08e，部署 23/23 PASS）

- **变更**：跑完 `v2-worlds-cap` 大样本（集群 7 节点、800 局 / 400 对镜像、tier4 v2、err=0、6534.6s≈109 min）：**ON(12 世界) 374 : OFF(25 世界) 426 → 46.8%，95%CI [43.3%, 50.2%]，双侧 p=0.071**。按跑前锁定判据（负向需 ≤47% **且** CI 上界<50%）未达负向门槛，正向更未达 → **inconclusive**。四批证据（24/144/192/800 局）方向一致偏弱、均不显著。
- **决策**：**不改 v2 默认世界数（仍 25）**；生产 `GD_V2_WORLDS=12` 继续作为**止血提速值**保留（速度约 2×，棋力劣化未被统计证实）。要把 3.2% 区间压到显著需 ~1600 对以上，成本不划算，暂不追加。
- **落在**：`reports/v2-worlds-cap-1211.md` 追加「终局 A/B」章节（执行命令/结果/判定/四批汇总表）；`dsh.experiments.json` 的 `v2-worlds-cap` 更新 `conclusion` + 结构化 `result`。本次为实验与文档变更、**无运行时代码改动**。
- **门禁/上线**：实验账本 strict、契约 14/14、L0 16/16、平台接线自检 87/87 全绿；本机 gitpush（第 2 条通路成功）`e815ecd..0b5c08e`；HCX `deploy.sh` ff-only + 重启 → 公网 **23/23 PASS**（startedAt=2026-12-13T12:15:53Z）。实验全程只跑离线、未设 `GD_MCTS_TIME_BUDGET`（保证可复现），未碰生产库/7002/注册登录；集群多次 `node.dead→node.revive`、过载节点自暂停后恢复，全程 err=0。

#### 掼蛋 AI 提速 P1-C：真人建议异步化（17:4x，a8e559b→e815ecd，部署 23/23 PASS）

- **变更**：`platform/ws.js` 的 `scheduleAITurn` 瘦身为「清旧定时器 + `++_turnGen` + `setTimeout(0, publishTurnSuggestion)`」，决策不再在 `afterAction → scheduleAI` 同步栈；新 `publishTurnSuggestion` 校验代次/回合后算牌发布，异常回落 pass 兜底，**20s deadline 从发布时刻起算**；`cancelTurnTimer`/`turnTouch`/`runTurnTimer` 均作废旧代次 + 撤待算定时器，防玩家出牌后旧异步建议复活。`runTurnTimer` 不变（只读 turnSuggestion）⇒「界面亮牌==托管出牌」不变量保持。
- **门禁**：`npm test` **142 pass / 0 fail**；`tools/check_platform_style.mjs` **87/87**（K5 12/12，新增「代次作废后不复活」「过期 gen 直调被拒」两项运行时断言，托管执行==建议两端同为 `♠9 ♣Q ♥8 ♥J ♦10`）；契约 14/14、L0 16/16、实验 strict 全绿。`public/` 未改 ⇒ 无 bump-assets、版本仍 `v=1797144650995`。
- **上线**：本机 gitpush `a8e559b..e815ecd`；HCX `deploy.sh` ff-only + 重启（startedAt=2026-12-13T09:45:14Z 晚于提交）→ 公网 **23/23 PASS**。7002、④b 凭据迁移未碰；生产机只 pull 未 push；不回显凭据。

#### 掼蛋 AI 提速 P1-B：在线预算管理钩子（17:3x，425f7ca→a8e559b，部署 23/23 PASS）

- **变更**：`games/guandan/engines/shared/mcts.js` 新增进程内覆盖值 `setBudgetOverrideMs/getBudgetOverrideMs`（L0 声明制：仅新增出口，未设覆盖时 `resolveBudgetMs` 逐字节不变）；`platform/admin_budget.js` + `server.js` 仅在 `GD_MCTS_ADMIN=1` 时挂载独立 loopback HTTP 服务（默认 :7801，仅 `GET/POST /budget`，`ms:null|"reset"` 回 env 基线，非法值忽略）。目的：把生产 `GD_MCTS_TIME_BUDGET=2000` 的调值从「改 drop-in + 重启」变成「本机一条 curl」，不必中断对局。
- **门禁**：`npm test` **142 pass / 0 fail**（新增 `platform/admin_budget.test.js` 3/3；串行逐文件）；契约 14/14、L0 16/16、实验 strict 全绿。`public/` 未改 ⇒ 无 bump-assets、版本仍 `v=1797144650995`。
- **上线**：本机 gitpush `425f7ca..a8e559b`；HCX `deploy.sh` ff-only + 重启（startedAt=2026-12-13T09:35:13Z 晚于提交）→ 公网 **23/23 PASS**。生产 `GD_MCTS_ADMIN` **未启用**（确认 flag=0、无 7801 监听、`curl` 不可达），钩子保持休眠；是否开 flag 待确认 loopback 上其他本地用户的隔离情况。7002、④b EnvironmentFile 凭据迁移未碰；生产机只 pull 未 push；不回显凭据。

#### 掼蛋 AI 提速 P1-A：真人回合建议降档 tier5→3（15:5x，2452ac1→425f7ca，部署 23/23 PASS）

- **变更**：真人回合建议的同步 MCTS 计算从 5 档降到 3 档（`platform/ws.js` scheduleAITurn 两条分支 + analyzeFor 默认/兜底档位），消除 tier5 单手 6~7s 卡住 afterAction 的体感卡顿（tier3 仅 1~11ms）；不动引擎、不改 `public/`（无需 bump-assets）、不碰 L0 锁文件。`decideWithAxes` 传数值 3（`strengthToTier` 数值直落 tier3，非字符串）。
- **代价**：建议不再是 MCTS 验证的最强档，「最佳参考」语义降级；「界面亮牌==托管出牌」不变量不变（15s 亮牌与 20s 托管同源 turnSuggestion，K5 自检证明一致）。备选 B（预算 2000→800ms 在线可调）/ C（异步化）/ D（世界数调优）已在会话中呈方案，用户选 A。
- **门禁**：`npm test` **139 pass / 0 fail**（与基线一致，串行逐文件跑避开并发卡死）；`tools/check_platform_style.mjs` **79/79**（G/G2/K1/K5 断言与对照档位同步 5→3；K5 运行时证明 turnSuggestion == 托管真正打出的牌）；契约 14/14、L0、实验 strict 全绿。自检中 J5「旧托管二次计算」锚点刻意保留 5（历史被删行，非现行档位）。
- **上线**：本机 `gitpush` 2452ac1..425f7ca → HCX 生产 `~/Codebase/muse-games` pull 式 `deploy.sh` ff-only + 重启 → 公网 **23/23 PASS**（startedAt=2026-12-13T07:59:33Z 晚于提交，证明确已重启）；线上 HEAD=425f7ca、版本 `v=1797144650995`（未 bump，纯服务端改动）、7002 测试实例与 ④b 凭据迁移（unit EnvironmentFile）均未碰。

#### 掼蛋领出「不要」按钮修复上线（13:4x，a3ef223→d293638，部署 22/22 PASS）

- **变更**：`public/app.js` 领出回合「不要」从 disabled 改为可点+明确 toast（内核规定领出不能过，不能放行 pass），消除「点了没反应」体感；`index.html` 资源版本 bump 到 `v=1797140133360`。
- **门禁**：`npm test` 106/106、契约 14/14、L0 16/16、`node --check` OK；未改 L0 锁文件。
- **上线**：本机 `gitpush` a3ef223..d293638 → 生产 `deploy.sh` ff-only + 重启 → 公网 **22/22 PASS**，线上 HEAD=d293638、版本一致、生产内核测试 17/17。
- **同日诊断（未改代码）**：下家卡 10~16s＝已知 `GD_MCTS_TIME_BUDGET=2000` 止血权衡；tribute 16 次 uncaughtException＝旧进程 ESM 模块残留，12:36:09 重启已自愈。详见本日 changelog。

#### 掼蛋逐手记录与多维分析上线（11:2x~12:3x，993ebd6→a3ef223，部署 22/22 PASS）

- **代码面**：新增决策前上下文采集/落库（`match_actions.decision_context` 列，迁移兼容老库）+ 逐手分析器（Node 权威版 + 浏览器轻量版）+ 回放页分析卡。两笔提交：`ebfa01d` 主体、`a3ef223` 口径微调（交叉核对后收紧 E1/E2/E3、拆 E4/E5、删误报标签，见下条 changelog）。`public/*` bump `?v=1797136110510`；部署验证 ASSETS 扩到 8 项（含动态 import 的 analyze_turn.js）。
- **门禁**：`npm test` 106/106、契约 14/14、L0 16/16、账本自洽、`node --check` 全过；受保护 L0 文件（game.js/replay.js）未改。
- **上线执行**：本机 `gitpush` 993ebd6..a3ef223（Clash 7890 一次过）→ 生产 `deploy.sh` ff-only + 重启 → 公网 **22/22 PASS**（ASSETS 从 7 扩到 8，验证项 20→22）。预检：生产 HEAD=993ebd6、工作树干净、未完局=0（满足重启红线）、服务 active、roomsActive=7（用户确认照常上线）。
- **上线后验证**：`match_actions` 已含 `decision_context` 列（迁移成功、无报错），非空行=0（尚无新对局，属预期）；线上版本=磁盘版本 `v=1797136110510`；生产代码上跑内核测试 17/17 绿、采集打包字段完整；API `SELECT *` 自动带出新列。老对局该列为 NULL、分析卡隐藏属预期。详见 `guandan-replay.md` §6。

#### 掼蛋生产上线：08c5928→993ebd6（11:1x，两次发布 20/20 PASS）

- **预检**（只读子代理）：本机工作区干净 HEAD=993ebd6；生产 HEAD=08c5928、工作区干净；生产库 `/home/baiyefeng/Codebase/muse-games/data/muse.db`（进程 fd 确认）matches 表无 status 字段、`ended_at IS NULL`=0（363 局全完成）⇒ 重启红线满足；服务 active、三 drop-in（budget=2000 / capture / worlds=12）在位；`/api/health` ok（注意 `/health` 只返 SPA HTML，真端点在 `/api/health`）。
- **代码面**：3d9f014 唯一运行时改动是 v2/base.js 新增默认关闭的 `GD_V2_TOPK_UP` 注入（逐字节等价，指纹 62893b35… 零漂移），其余为 ab_collide 统计修复/flag 清单/账本报告；993ebd6 纯文档账本收口。生产未设新 env，上线后行为不变。
- **执行**：`gitpush` 遇直连三次失败（经手测确认其中一次实为 `Everything up-to-date` 但脚本判失败——gitpush 判定缺陷，待记踩坑）；手动 gitpush 成功后执行 `ssh hcxbaiyefeng 'cd ~/Codebase/muse-games && bash deploy.sh'` → ff-only 更新 + 重启 + 公网 20/20 PASS，生产 HEAD=993ebd6，线上版本=磁盘版本 `v=1796899810788`。

#### 掼蛋生产上线：754beca→08c5928（7 commit），20/20 PASS（01:5x）

- **上线前核查**（子代理只读）：生产 `/home/baiyefeng/Codebase/muse-games`，HEAD `754beca`、工作区干净；matches 表无 status 字段，完成判据 `ended_at IS NULL` = **0**（361 局全完成）→ 重启红线满足；服务 `Restart=always`，三个 drop-in（budget=2000 / capture / worlds=12）随 systemctl cat 确认。
- **执行**：`bash /root/bin/muse-release` —— 工作区干净检查 → gitpush → 生产 `deploy.sh`（ff-only + 重启 + 端到端验证）。
- **结果**：生产 HEAD `08c5928`（落后 7 个 commit 全部同步：A 阶段解耦 / B-1 / B-2 / B-3 / A 方案 / v1 验证 / ABCD 文档），健康检查 ok（roomsActive=7、suspendedRooms=7，秒级重连兜底），公网 **20/20 PASS**、线上版本=本地磁盘版本 `v=1796899810788`。

#### B 补缺 topK=7 实验搭建 + 清尾（01:5x~02:1x，集群待跑）

- **背景**：B 阶段核查发现 topK 原定 3/5/7 三档只测了 5→3（负向），缺 7 档；用户授权先补齐再清尾、搞完再议 C。
- **独立 flag**：因账本 flag 全局唯一（`check_experiments.mjs:87`），`GD_V2_TOPK` 已被 B-2 占用，新开 `GD_V2_TOPK_UP`（on=7）。v2/base.js 加一行注入；默认未设走共享 5，逐字节等价。
- **落纸**：新建 `reports/v2-topk-up-1213.md`（跑前标准锁定：≥53%且CI下界>50%正向 / ≤47%且CI上界<50%负向）；账本加 `v2-topk-up`（第 33 条）；`check_experiments.mjs` 权威 flag 加 `GD_V2_TOPK_UP`；重生成 `dsh.cluster.json`（active 22）。
- **验证**：确定性 12/12、账本自洽、语法 OK；默认路径指纹 git stash 对比前后均 `62893b35…`（零漂移；相对 B-2 基线 `f1b501c4…` 的变化是 A 方案 maxSteps 80→40 造成，非本次注入）。本地归属自检 count=3 运行中。
- **清尾**：① `ab_collide.mjs` 的 `--games N` 返回 `NaN 局` 缺陷已修——主进程聚合读旧口径 onWin/offWin，而 `--sub` 默认走 ab_core N1 口径输出 `{games,lowWin,highWin}`，字段名不匹配；改为兼容两种口径，实测 8 局 4:4 正常。② `check_style_axes.mjs:424` 的"硬编码扫描"经实测已修（静默通过），无需再动。③ 三个 B 实验 flag 仍在源码（生产 worlds.conf 正用 WORLDS=12），保持 `active` 是正确语义，不强改 retired。

#### 掼蛋 MCTS 路线图总览落纸 + B 阶段核查：未完全收尾，不进 C（01:4x~01:5x）

- **背景**：用户要求讲清 ABCD 四阶段、修注释债、更新技术文档进笔记系统，并检查 B 阶段是否做完、做完才进 C。
- **权威定义核清**：ABCD 路线图**全仓 md 无定义**，唯一权威源是会话 seq 16320（用户定目标）→ seq 16371（助手当场给出四阶段方案）；changelog 12-12 条目只是事后追记。架构四维解耦（architecture-retro-1211.md:100-110）是另一套编号，不可混。
- **注释债**：`v2/base.js:194` 仍写"共享默认 80"，实际 A 方案已改 40 → 改为 40 并补时点说明（`mcts.js:446` 的 rollout 形参默认 80 刻意保留，两调用点都显式传值，不动）。两份报告标题残留"(待跑)"一并修正。确定性 12/12、账本 32 条自洽、语法 OK。
- **新建文档**：`reports/mcts-roadmap-abcd-1213.md`——四阶段总纲、五条红线、A/B/C/D 状态、C 阶段链路第 6 环断点（rollout 中立性治理红线）、D 阶段能力块地图。
- **B 阶段核查结论**：**未完全收尾，按用户条件不进 C**。四旋钮中 maxSteps 正向 / topK 负向 / worlds inconclusive 三组已有集群数据；**topK 原定 3/5/7 三档只测了 5→3，缺 7 档**，且 topK=3 负向不推出 7 的走向；timeBudget 是墙钟诊断开关、按权威理由有意不做棋力 A/B（非遗留）。另四个实验 status 全 `active` 未回收、两处工具缺陷（ab_collide NaN、check_style_axes 硬编码扫描）待清。
- **下一步待用户拍板**：补跑 topK=7（补齐 B）或带着缺口进 C；本轮不动手。

#### 掼蛋 MCTS A 方案完成：共享默认 80→40 两引擎交叉验证（01:4x）

- **背景**：用户选 A（共享默认改动）并要求复跑 v1 验证（B-3 只测了 v2）。核实影响面：共享默认在 `mcts.js:485/:651`，改后 v1/v2 都吃到。
- **改动**：`muse-games` 提交 `8c3aded`——共享默认 `?? 80`→`?? 40`；v1 加 `GD_V1_MAXSTEPS` 注入（默认未设→走共享40，零变化）；账本 `v1-maxsteps-verify`。门禁绿、确定性 12/12。
- **v1 结果**：集群满 800 局（7 节点全参与，含修好的 Pixel6Pro，err=0，仅 729s≈12分钟——对比 B-3 6节点/3h，热加入+负载门+多一节点显著提速）。ON(旧默认80) 364 : OFF(新默认40) 436 → on 胜率 **45.5%**，95%CI[42.08,48.96]，p=0.0121 → 旧80显著更弱，反推 40 胜率 54.5%。
- **结论**：v2（56.8%, p=0.0002）与 v1（40 胜率 54.5%, p=0.0121）方向一致、量级接近，**两引擎交叉印证 maxSteps=40 更强**，A 方案完整验证通过。默认已是 40。详见 `reports/v1-maxsteps-verify-1213.md`。提交 `43ec440`。

#### 掼蛋 MCTS B-3：maxSteps 80→40 显著正向（00:06 完成）

- **背景**：B 阶段逐个调 MCTS 旋钮。B-1（worlds）inconclusive、B-2（topK 5→3）显著负向；剩 `maxSteps`（单 rollout 步数上限）从未 A/B。跑前诊断 144 次采样：≥40 步占 44.4%、=80 占 11.1%，砍 40 省约 34.5% 步数，非死旋钮。
- **改动**：`muse-games` 提交 `2a00536`——仅 v2 加 env `GD_V2_MAXSTEPS`（默认未设→不写 opts.maxSteps，走共享默认 80，逐字节等价）；新增 `tools/mcts_default_fingerprint.mjs` 跨提交指纹（B-2 基线 `78e4c4c` 与改后指纹同为 `f1b501c4…`，默认零漂移）；账本加 `v2-maxsteps-cap` 并声明进 `dsh.cluster.json`。
- **结果**：集群 784 局（err=0，6 节点，3.0h），ON(40):OFF(80)=445:339 = **56.8%**，95%CI[53.27,60.19]，p=0.0002 → 按跑前标准判**正向**。与 B-2 机理自洽（砍候选面变弱 vs 砍估值尾部变强）。默认仍保持 80，是否切换另行确认。
- **插曲**：运行中集群升级热加入能力（`q.join()`/`startPoolKeeper`），但本进程启动于升级前约 2h、无该能力且无断点续跑，核实后不重启、跑完当前轮；Pixel6Pro 开局缺席未参与。详见 `reports/v2-maxsteps-cap-1212.md`。
### 2026年12月12日

#### B-2 topK 5→3 集群 A/B：显著负向，保持默认 5（commit 78e4c4c）

- **背景**：B-1（世界数）判定 inconclusive 后转 B-2。MCTS 候选数此前**从未做过 A/B**——只走 `mcts.js:614` 的 `opts.topK ?? 5`，两个引擎都没传过，`GD_MCTS_TOPK` 这个 env 名在源码里根本不存在。
- **方案**：新增 v2 专属 `GD_V2_TOPK`（默认未设 → 不写 `opts.topK`，走共享默认 5，**逐字节等价**），改动仅 `v2/base.js` 一个 `if`；账本登记 `v2-topk-cap`（on=3/off=5、engine=v2、tier4、mirror-seed、probe）并同步权威 flag 清单；重生成集群配置。
- **验证**：确定性门禁输出与 A 阶段基线**逐字节一致**；`npm test` 89/89、契约 14/14、L0 16/16、账本 30 项自洽；归属自检 `SELFCHECK ✅`（探针 90/113 条落对座位）。
- **结果**：集群 784 局（400 对，err=0，2.5h）→ ON(topK=3) **363** : OFF(topK=5) **421** = **46.3%**，95% CI [42.84, 49.80]，**p=0.0418**。按跑前标准（≤47% 且 CI 上界 <50%）判定**负向：候选数保持 5**。
- **解读**：缩窄候选集确实弱约 3.7 个点——被砍掉的第 4/5 名候选对棋力有实质贡献，"省 40% rollout" 被棋力损失抵消。
- **方法论教训**：中途读数全为噪声（128 局 43.8% p=.18 → 256 局 48.1% p=.57 → 384 局 47.4% p=.33），只有跑满预注册样本才落到显著负向；中途不可下结论。
- **集群健康**：节点掉线 10 次、revive 成功 8 次（B-1 修的 `d423894` 生效）；HCX/P50Pro 各耗尽 2 次 revive 额度后退出，属预期（与 bench/gen 同设计），缺 16 局（2.0%）。

#### B-1 世界数 25→12 集群 A/B（inconclusive；commit 80c458e）

- **背景**：A 阶段解耦后开始 B 阶段调旋钮。全仓核验：`GD_MCTS_TOPK`/`GD_MCTS_MAXSTEPS` 不存在（未接线），`GD_MCTS_TIME_BUDGET` 是墙钟诊断开关（污染可复现性），只有 `GD_V2_WORLDS` 真正接线且未做集群规模验证。历史日志里 `GD_MCTS_STEPS=30→53.3%` 是废数据（flag 从未进源码，两臂同配置）。
- **方案**：重生成 `dsh.cluster.json`（把 `GD_V2_WORLDS` 的 engine=v2/tier4/mirror-seed 声明与 env 透传补进集群配置）→ 本地小样本归属自检（`SELFCHECK ✅`，探针随座位翻转）→ 集群 `--task experiment --spec v2-worlds-cap --games 400 --no-selfcheck`。
- **结果**：三批方向一致指向「12 世界略弱」但**全不显著**：本机 24 局 45.8%、集群 144 局 47.2%（p=0.56，CI[39.3,55.3]）、集群 192 局 47.4%（p=0.52，CI[40.5,54.4]）。400 对未跑满即中止。**判定 inconclusive：不改默认、不把 25→12 当正向优化推广**；生产 `worlds.conf=12` 的提速收益与棋力结论解耦，是否保留单独决策。
- **工具缺陷两则（顺带修）**：① `dsh-cluster` 的 `runExperiment` 无节点掉线自愈（不像 bench/gen 有 `q.revive()`）——派子代理按同款补齐，commit `d423894`（仅 `bin/cluster.mjs`，+28/−1，实测 revive 生效 12 死 11 活）。② 真正批量掉线根因：`sh()` 的 `execFile(timeout)` 超时会杀本地 ssh 客户端，远端分片 >30min 时在 30min 处被整批切断；调大到 2h 后不再有 30min 批量断，但集群节点整体过载（load 2~3×、SSH 间歇失败）无法在合理时间跑完。
- **门禁**：账本自洽 29 项、契约 14/14、确定性 12/12 全绿。

#### v2 进贡还贡卡死修复（11:5x，commit 754beca）

- **现象**：用户报 room_11 卡在进贡还贡不推进，点「恢复牌局」进去仍卡住（截图停在「上家正在还贡给对家」）。
- **根因**：`games/guandan/tribute.js` 用 `export { chooseTributeAction } from './capabilities/tribute_strategy.js'` 做 re-export，**re-export 不会在模块作用域内创建绑定**；同文件 `decideTributeFor:140` 直接调用 `chooseTributeAction` → `ReferenceError`。`platform/ws.js` 的 `scheduleTributeAI` 无 try-catch，异常被 setTimeout 静默吞掉，还贡永不执行、无日志。v2 走策略分支（`useStrategy=true`）才触发，v1 默认关不受影响——**早已存在的 bug，与 12-11 时间预算改动无关**。
- **修复**：`tribute.js` 顶部补一行显式 `import { chooseTributeAction } from './capabilities/tribute_strategy.js'`；同步更新 L0 契约 sha256（`d2d3cbce…`→`45f47314…`）。
- **验证**：本地+生产构造 room_11 同形 task 复现，从 `THREW` 变为返回 `{card,reason}`；契约 14/14、L0 16/16、确定性 12/12、平台 79/79、账本自洽。commit `754beca`，生产已 pull+重启（PID 3496979），room_11 推进到 `phase=playing`。
- **附带澄清**：room_11 `paused_at` 反复出现是 `Room.persist()` 的 SQL 每次写 `datetime('now')`（即使 status=playing），不代表真暂停；`leave()` 局中离座会自动封盘（lobby.js:177）是设计行为。

#### MCTS 生产时间预算上线（01:2x~01:5x，commit 85c3e8b）

- **背景**：用户报生产出牌慢、`v2·大师(tier5)` 偶发几十秒。实测生产机单手决策 **~21 秒**（同机同局面），此前把世界数 25→12（commit a5efcb5）只有 2×、杯水车薪。
- **根因**：`engines/shared/mcts.js` 的 `resolveBudgetMs` 默认返回 `Infinity`，CFG 里的 `mctsBudget:80` 从未生效，每手跑满世界数×候选×80 步 rollout，无墙钟上限。
- **方案（用户选 C）**：扩展 `resolveBudgetMs`——env 未设→Infinity（确定性门禁路径逐字节不变）；`='1'`→用 opts 的 budget（旧兜底）；正整数→直接作墙钟上限。`mctsRank`/`evalPass` 已有 deadline 检查，粒度单次 rollout 3~18ms。生产 drop-in `budget.conf` 设 `GD_MCTS_TIME_BUDGET=2000`，与既有 `worlds.conf=12` 叠加。
- **实测**：生产同机 20599~23089ms → 2511~2676ms（约 8×）。代价：搜索量降约 10 倍，**棋力可能下降**（用户确认走 C 时已知此取舍）；生产结果不再跨进程确定（测试默认不设 env，不受影响）。
- **踩坑（教训已入 agent-lessons）**：① 跨机器对比耗时（生产 43s vs 本地 8s）得出的「5× 提速」是假象；② 引擎跨进程本就不确定（MCTS `setRng`+洗牌），逐手对比验证无效；③ 给 `estimateHands` 加缓存零收益——rollout 每步手牌都不同，缓存不命中，反而多 key 构造开销。以上三条均被自我证伪、未上线。
- **验证**：确定性 12/12、契约 14/14、账本自洽；commit `85c3e8b`，生产 PID 3194361→（还贡修复后）3496979，`verify_deploy` 公网偶发随机单资源 fetch 失败（每次不同文件、重试即 200，系手机出口抖动非部署问题）。回退=删 `budget.conf` + daemon-reload + restart。
### 2026年12月11日

#### 掼蛋 v1/v2 两引擎彻底解耦 + v2 自有底座+MCTS 上线（14:36）

- **背景与目标**：用户要求按「底座归底座、两引擎独立发展、从门禁放出来」大规模重构；本会话完成四维度解耦
  （贡还策略抽能力积木、删旧内核 2435 行、删门面死耦合、MCTS 上移共享），最终让 v2「谋定」彻底摆脱 v1 决策依赖。
- **架构落点**：v2 决策核心 = `engines/v2/base.js`（自有启发式底座，业务语义量纲、不读 v1 数值字面量）
  + `engines/shared/mcts.js`（零 v1 依赖的共享搜索，tier≥4 默认注入）；`engines/v1/compat.js` 临时桥删除，
  v2 零 v1 决策 import。两个引擎各自注入自有 policy 复用同一套搜索——「公共设施共享、决策核心独立」。
- **强度与代价（集群 7 节点、400 对 tier4 A/B、err=0）**：v2 纯底座 vs v1 45.6%（弱 4.4 点，p=0.013）；
  注入 MCTS 后相对纯底座 53.4%（p=0.056），合成 vs v1 约 48.6%，残差约 1.4 点；速度代价约 4.7×
  （`estimateHands` 在 rollout 里更重，缓存优化待办）。
- **途中纠偏（三次口径陷阱，均落报告）**：① `playsBomb` IIFE 缺 `()` 的「缺陷」修复后 v1 反弱 3.9 点
  （歪打正着撑起「队友领出永远 pass」，默认保持 0，见 `reports/fix-yield-bomb-1211.md`）；
  ② 集群 A/B 工具 `--engine` 未透传导致三轮 50:50「中性」全作废（已修 + ENGINE-ECHO 回声守护，
  见 `reports/ab-tool-defect-1211.md`）；③ 真人样本三类扫描（v1 1902 / v2 860 条）各类错误率均 ≤2.5%，
  旧「空放炸弹 4.2%」是引擎动作口径、本次 1% 是真人出牌口径，不矛盾。
- **门禁全绿**：契约 14/14、L0 16/16、experiments 28 条、determinism 12/12（逐字节一致）、
  `npm test` 全过、style_axes 29/29、platform_style 79/79（2 条 BAD 为既有、stash 复证）。
- **上线**：`gitpush` dev → GitHub main `9b39abb..d7ed1e2`，生产 HCX 执行 `deploy.sh`（ff-only pull + 重启
  `muse-games`），端到端 `verify_deploy.mjs` **20/20 PASS**；生产 HEAD `d7ed1e2`，新进程 14:36:29 启动
  晚于提交 14:16:30（确认内存为新代码），health ok（`engineDefault:v1` 仍是默认引擎，未改，符合预期）。
- **文档**：新增 `docs/guanlan-08-mcts.md`（MCTS 讲透手册，10 节带源码行号），更新 INDEX / guanlan-03 引擎轴。
  生产未动任何数据，未碰 7002 测试实例。
### 2026年12月10日

#### 房间参观功能上线 + 三轮显示修复（18:5x）

- **需求**：用户在新会话提出「房间参观」——自己不在房里、别人正在打，点进去看实况。选定阶段1「只读实况，不亮手牌」（推荐方案），用户要求逐个审核、完成后「按流程上线」。
- **方案**：服务端加订阅与独立投影广播，前端复用现有牌桌画只读视角；零内核/DB 改动。参观者 `publicState` 投影为 `mySeat=-1`/`myHand=null`，只含公开信息（牌数/出牌/轮到谁），三类动作（出牌/不要/分析）全拒绝防泄露。
- **改动**：代理做后端（Lead 修其在测试文件里的多处笔误：`test.after` 被覆盖、`wsSafeClose(ws)` 变量错、连接竞态），Lead 做前端审核。`platform/ws.js` 加 `watch_room`/`unwatch_room`/五条清理路径/`decorateRooms`；`server.js` sweep 钩子；`public/app.js` 加参观状态与只读牌桌；`style.css`/`index.html` 配套。新建技术手册 `guandan-watch.md`。
- **用户验收三轮反馈**：①「最下面只显示对局中，没有参观按钮」→ 根因是首帧 rooms 漏 `watchable`（只在广播那条补了），抽 `decorateRooms` 统一首帧+广播 + 前端兜底判断；②「下面差个人」→ `renderSelfSeat` 见 `mySeat<0` 清空，下方 0 号位消失；③「下面的人显示方式应和其他人一样、位置对称」→ 房客专用横条换成 `seatBlock()` 同款圆形座位卡、加下方 grid 行、出牌槽对称。
- **验证**：`npm test` 89/89（新增 5 条参观测试，含首帧回归）、契约 20/20、L0 16/16；真机由用户双账户浏览器验收。
- **上线**：四次 `muse-release` 均 20/20 PASS——功能 `89f1a3c`（v=1796897230162）、首帧修复 `3cc9bd5`、下方座位 `421d82d`、对称显示 `9b39abb`（末次 10:50 UTC）。生产 HEAD `9b39abb`，健康 ok。

#### 复盘金边指示器修滞后一位（17:2x）

- **问题**：用户指出金色光环（当前该谁出牌）指示「落后了一位」。
- **根因**：`replay-board.js` 用 `state.actions[step - 1]?.seat` 判定高亮，那是「第 step 步刚出完牌的人」；但第 step 步完成后用户看到的是桌面新状态，此刻金边应该指向**下一个该出牌的人**，故滞后一位。
- **改动**：Lead 直接改。改为从 `step` 起向后找第一条 `play`/`pass` 动作的座位作为 active，并跳过 `anti_tribute`/`tribute`/`return` 开局环节（不是出牌；step=0 时若首条是抗贡会误指错人）。循环提到卡片循环外只算一次。
- **验证**：真实对局335 实测 step=0 金边跳过抗贡指向真正首出者 seat1，step 1-6 逐一对照动作序列正确不滞后。`npm test` 84/84。
- **上线**：`bump-assets.sh` `1796893799449 → 1796894570462`，commit `eae5307`+`c9097ae`，`muse-release` 20/20 PASS。

#### 复盘改每家面前固定出牌槽 + 轮次条（17:1x）

- **问题**：用户反馈窄屏下手牌横向滚动「显不全」；出牌区按「有出牌才列」排序导致人员位置乱跳、看不到轮次。用户诉求：人员固定、每家出牌放各自面前、显示轮次。
- **方案**：用户在三选一中选「方案 B：2×2 卡片，每家卡片内固定显示自家出牌」。
- **改动**：Lead 直接改。① `replay-core.js` 的 `table[step]` 改结构为 `{slots:[4], roundNo, best}`——slots 按座位 0/1/2/3 顺序恒定（本轮无动作为 null），新增轮次计数（有人领出 +1）和当前最大牌 `best`。② `replay-board.js` 每家卡片内加 `.rb-slot` 固定出牌位（出牌/「不要」/留空），顶部加轮次条「第 N 轮 · 当前最大：谁出的什么牌」，已出完座位 `.done` 淡出；手牌展开由横向滚动改**换行平铺**。③ `style.css` 删 `.rb-table-plays/.rb-tp/.rb-lastplay` 系列，新增 `.rb-slot/.rb-round/.rb-card.done`。
- **验证**：真实对局335 实测 slots 恒为 4、轮次号递增正确、best 随压牌更新；第6步各家手牌数/出牌/PASS 逐一核对正确。`npm test` 84/84、契约 20/20、L0 16/16。
- **上线**：`bump-assets.sh` `1796892759231 → 1796893799449`，commit `4d41f97`+`a9cdbe3`，`muse-release` 20/20 PASS。

#### 复盘手牌按牌力排序 + 台面保留整轮出牌（16:5x）

- **问题**：用户验收 2×2 卡片版后提两点——① 展开的手牌没排序，乱七八糟，不像打牌；② 出牌区只显示当前一步，上家出的牌立刻消失，看不到「他出一对5、我出一对6、下家一对10」的压制过程。
- **改动**：Lead 直接改。① `replay-core.js` 加 `cardSortVal/suitSortVal/sortCards`（复刻 app.js 牌桌排序规则：牌力降序、同点数 ♠♥♣♦、红桃百搭置顶、级牌 800、王 1000/900），返回前对所有快照手牌排序。② 新增 `table[step]` 预计算：一轮内从领出到当前步各家出的牌全部保留，同一座位只留最近一次动作，有人领出新牌才清台。③ `replay-board.js` 加台面区域渲染 `board.table[step]`，标明谁出的牌；卡片内原「本步出牌」移除避免重复。④ `style.css` 补 `.rb-table-plays/.rb-tp` 样式，并把 `.rb-tp .mini` 加入全部 12 条牌面子规则（否则台面牌无牌面）。
- **验证**：真实对局335 实测 table 长度=99=total；第1-4步台面累积、第5步过牌后仍保留该轮、领出时清台，符合打牌直觉；手牌降序 PASS（级牌 5♦ 排首位）。`npm test` 84/84、契约 20/20、L0 16/16。
- **上线**：`bump-assets.sh` `1796891958162 → 1796892759231`，commit `1e6420d`+`ae8f772`，`muse-release` 20/20 PASS。

#### 复盘改 2×2 卡片布局：每家只显牌数、点卡片展开手牌（16:4x）

- **问题**：上版（平铺手牌）真机截图仍「完全不可用」——竖屏 360px 下四家各约 27 张牌共 108 张同时平铺，绝对定位四角排版必然互相覆盖，左右两家 4 行手牌与上下两家叠成一团。
- **根因**：布局方向错——竖屏物理上塞不下四家全部手牌，调参（缩到19px、去重叠）无效。
- **改动**（用户选定方向「每家只显牌数，点哪家才展开」）：Lead 直接改，不再派代理。`replay-board.js` 渲染改 2×2 卡片网格（正常文档流、不重叠）：默认每卡只显玩家名+名次+「剩 N 张」大字+「看牌▼」；点卡片用模块级 `expandedSeats` Set 记住展开态，展开后该家手牌横向滚动平铺（不换行堆叠）；本步出牌单独显示、当前步座位金边高亮。`style.css` 的 `.rb-*` 整段重写为卡片样式，彻底删掉旧 `.rb-table` 绝对定位四角规则。
- **验证**：`node --input-type=module --check` 通过；无旧绝对定位残留；`npm test` 84/84、契约 20/20。
- **上线**：`bump-assets.sh` `1796891418946 → 1796891958162`，commit `dbdfbba`+`11b4a4b`，`muse-release` 20/20 PASS，线上版本一致。

#### 复盘棋盘 UI 修复：手牌糊成一坨 + 按钮竖排（16:3x）

- **问题**：用户真机截图反馈阶段1棋盘「全部糊成一坨」——四家手牌叠成一团白字看不清；播放控件「上一步/下一步/播放」被压成窄列、文字竖排（上/一/步 三行）。
- **根因**：① `.rb-hand .mini { margin-left:-14px }` 且靠 `:hover` 展开，手机无 hover → 永远 -14px 重叠；② `.replay-controls button { flex:1 }` 均分挤压窄屏按钮；③ 出的牌 `.rb-lastplay.play-top` 复用 table.css 父选择器样式（绝对定位+负 margin）乱叠。
- **改动**：单代理做、Lead 审核 diff。手牌改平铺+自然换行（去负 margin、去 hover、flex-wrap、max-height 限约两行），点座位切换 `.expanded` 展开看全部；播放按钮改 `flex:0 0 auto + white-space:nowrap`、进度 `flex:1`，一行不折字；出的牌去 `play-top` 并补齐独立 mini 牌面样式（尺寸/背景/红/级/百搭/王，否则变裸字）；小屏 mini 缩至 19×27。
- **验证**：`node --input-type=module --check` replay-board.js 通过；`npm test` 84/84、契约 20/20、L0 16/16。
- **上线**：`bump-assets.sh` `1796890709789 → 1796891418946`，commit `2d0dd8e`+`c97d72f`，`muse-release` 20/20 PASS，线上版本一致。

#### 图形化复盘阶段1：四家全亮牌 + 播放控制上线（16:2x）

- **需求**：用户要做大复盘——「像正常打牌那样看着他们出、可暂停、四家牌全亮出来研究决策逻辑」。用户选「全亮牌+自动播放+基础分析（推荐）」+「阶段1先出可玩版验完再做阶段2分析」。本次上线阶段1（棋盘+播放+全亮牌，分析留阶段2）。
- **方案**：不动 L0 内核/DB/服务端。关键事实：`matches` 表已有 `seed/level_start`，`match_actions` 已有全部动作，`/api/matches/:id` 已整体返回 match 行；内核 `ReplayCursor` 就是「seed 重建+逐步回放」状态机。前端原本是纯文字流水。
- **改动**：单代理做、Lead 逐文件审核 diff。新增 `public/replay-core.js`（浏览器轻量重建：mulberry32+buildDeck+动作重放，每步四家手牌快照）、`public/replay-board.js`（四家棋盘渲染，下0/上2/左3/右1固定视角，当前步座位金边高亮+出的牌放大显示）；`app.js` 加 `window.__replayBridge` 播放器桥（播放/暂停/单步/速度0.5x/1x/2x，离开视图自动停表）；`index.html` 加棋盘容器+播放控件+文字记录折叠；`style.css` 加 `.rb-*` 样式含360px适配；`verify_deploy.mjs` 资源登记 5→7。
- **验证**：`npm test` 84/84、契约 20/20、L0 16/16、账本自洽全过；**真实数据等价性**：生产对局335（99步完整局）浏览器重建 vs 内核 `ReplayCursor` 初始手牌逐张一致、99 步逐步手牌 0 次不一致——证明亮出的牌是真实牌。审核修正 2 处：级牌推断 `power 14→800`（LEVEL_CARD_VALUE，代理沿用了 Lead spec 的笔误）；动态 `import('/replay-core.js')` 补 `?v=` 防 24h 长缓存。
- **上线**：`bump-assets.sh` `1796889753560 → 1796890709789`，commit `8299345`（功能）+ `c4f8f15`（版本号），`gitpush`（5f57b84..c4f8f15），`muse-release` Fast-forward + 重启 + **20/20 PASS**（新增两资源各 200+长缓存），线上 `v=1796890709789` 一致。
- **待办**：用户真机验收棋盘/播放体验；阶段2「基础分析」（可解释提示：炸弹必要性/压队友/有无更小压牌）待启动。

#### 复盘两处显示修复：大小王与出完名次（16:0x）

- **问题**：用户看复盘截图圈出两处——① 出牌记录里王显示成 `joker`，不区分大小；② 「出完 · 第　名」名次数字空。
- **根因**：① `renderReplay()` 用 `id.split('_')[0]` 取牌面，普通牌 id 如 `♠9_0` 正常，但王牌 id 是 `joker_big_0`/`joker_small_0`，首段就成了 `joker`。② 服务端写 match_actions 的 payload 只序列化 `{cards,info,from,to,seats}`，没写内核 finish 记录里的 `rank`，前端 `payload.rank` 取不到；但 `/api/matches/:id` 返回的 players 里有 `finish_rank` 可用。
- **改动**：单代理做、Lead 审核时又发现代理把 joker 写成 `${parts[1]}王` 会拼成「big王」（内核 id 是英文 big/small，见 rules.js:29-30），Lead 修正为正确映射。只改 `public/app.js` 的 `renderReplay()`：joker 按 `big/small`（及中文「大/小」兜底）显示「大王/小王」；finish 名次用 `payload.rank ?? finishRankBySeat[a.seat] ?? '?'`，seat→finish_rank map 从 replayData.players 收集。不动内核/服务端，历史数据兼容。
- **验证**：`npm test` 84/84、契约 20/20、L0 16/16；纯逻辑自测 `['♠9_0','joker_big_0','joker_small_0']` → `♠9 大王 小王`，`['♥K_1','joker_大_0','joker_小_0']` → `♥K 大王 小王`。
- **上线**：`bump-assets.sh` `1796889255963 → 1796889753560`，commit `5f57b84`，`gitpush`（4885bc1..5f57b84），`muse-release` Fast-forward + 重启 + 16/16 PASS，线上版本一致。

#### 战绩 tab 改两字 + 对局列表日期改本地时间（15:5x）

- **需求**：首页 tab「我的战绩」改「战绩」（免得手机折行）；战绩页对局列表中间日期用本地时间（原为 UTC，慢 8 小时）。
- **改动**：单代理做、Lead 审核 diff。`public/index.html` L67 文案改「战绩」；`public/app.js` 新增 `fmtMatchTime()`（约 L931-955）替换原 `(m.started_at||'').slice(0,16)`。自写而非复用 account-ui.js 的 `fmtDeviceTime`，原因：① app.js 先于 account-ui.js 加载；② `fmtDeviceTime` 无条件给输入补 Z，对已带 Z 的 ISO（`2026-12-10T07:46:37.520Z`）会解析成 NaN 原样返回，等于没转换。新函数兼容三种输入：ISO 带 Z、带 ±HH:mm 偏移、DB 空格无标记（补 Z 按 UTC 解析），输出 `MM-DD HH:mm（相对时间）`。
- **验证**：`npm test` 84/84、契约 20/20、L0 16/16；node 实测 Shanghai 时区下 `07:46:37Z` → `15:46`。
- **上线**：`bump-assets.sh` `1796888773097 → 1796889255963`，commit `4885bc1`，`gitpush`（79dd1b0..4885bc1），`muse-release` Fast-forward + 重启 + 16/16 PASS，线上版本一致。

#### 抗贡浮层只在真新开局弹，恢复牌局/刷新重进不再补播（15:4x）

- **问题**：用户恢复牌局进桌面、打到一半时突然弹「抗贡成功！头游先出」浮层，2.6 秒后自动消失，感到突兀。
- **根因**：抗贡开局没有 tribute_step/done 消息，`public/app.js` 原本靠"收到带 room 状态 + 本局 tribute 里有 anti 记录 + `_shownAntiKey` 去重"补播一次动画；但抗贡记录整局一直留在 `tributeLog`，页面重载/恢复进场把模块级 `_shownAntiKey` 重置成 null，于是第一次收到 room 状态又补播一次。与本日品牌改动无关，是历史遗留。
- **改动**：单代理做（自包含规格、改完 Lead 审核 diff），只动 `public/app.js`：删掉 handleWS 里"靠 room 状态补播"整段；把抗贡判断挪进 `case 'game_started'` 分支（真正新开局才收到该消息），`const room = msg.room || roomState` 取 tribute 与 key，`_shownAntiKey` 去重防重复消息弹两次。恢复/刷新走普通 room 状态，不再触发。`tribute_step/done` 的普通进贡动画不动。
- **验证**：`npm test` 84/84、契约 20/20、L0 16/16 全过。
- **上线**：`bump-assets.sh` 版本 `1796887948377 → 1796888773097`，commit `79dd1b0`，`gitpush`（2fc410b..79dd1b0），`muse-release` Fast-forward + 重启 + 16/16 PASS，线上 `v=1796888773097` 与本地一致。

#### 掼蛋首页/游戏页品牌换「贵酱掼蛋」+ 圆形印章 logo 上线（15:3x）

- **需求**：用户要求游戏页标题和首页顶栏品牌从「掼蛋/…」改为「贵酱掼蛋」，并尽量用上已有的贵酱 logo。
- **素材**：沿用 `public/assets/guizhou-jiangjiu-emblem.png`（1257×678 圆形「酱」字印章，透明底）；另有横版「贵酱·绵柔酱香」logo 未用。用户选圆形印章方案；窄屏（≤430px）游戏页只留印章 +「贵酱」二字、隐藏「掼蛋」以给 AI 摘要/按钮让位（局数「· 2」保留）。
- **改动**：`public/index.html` 两处品牌元素加 `<img class="brand-logo">` + 文字（游戏页「掼蛋」包进 `.brand-full` 供窄屏隐藏）；`public/style.css` 加 `.brand-logo` 基础样式（20px）与 `.brand` inline-flex；`public/table.css` 游戏页 logo 默认 16px、≤430px 15px、≤360px 13px、横屏 v4 14px，顺序放在窄屏媒体查询之前避免覆盖。
- **上线**：`bump-assets.sh` 版本 `1796887291279 → 1796887948377`，commit `2fc410b`，`gitpush` 推送，`muse-release` 一键发布——Fast-forward、重启、16/16 PASS，线上版本与本地一致；生产 logo 图片 HTTP 200（141757 字节）。
- **验收**：真机确认首页顶栏与游戏页顶栏的印章 logo 显示、「贵酱掼蛋」文字、窄屏/横屏不挤压按钮。

#### 掼蛋登录后首页与房间列表 8 项 UI 优化上线（15:2x）

- **需求**：用户要求继续优化网页版登录后首页/房间列表，给出 A~H 共 8 项建议并要求「全都要、派代理一个一个做、逐个审核」。按 A→H 顺序逐项派 subagent 实现，lead 逐项核对后放行下一个；每代理只改其 scoped 文件，禁止升级资源版本号/git 操作。
- **成果**：① A 顶栏精简为「掼蛋/用户名/账户」三块，退出与游客转正提示移入账户面板（`window.museLogout()` 复用原逻辑，事件委托绑定）；② H 房间空态改为引导卡「创建第一桌」；③ B 切排行榜/战绩 tab 自动拉最新数据；④ G 刷新改右下悬浮 ↻ 圈（转圈反馈）+ 时间戳常驻并随 WS 广播更新；⑤ E 房间卡标题带 AI 档位徽章、meta 带真人/AI 构成 + 建桌相对时间，服务端 `platform/lobby.js` `list()` 下发 aiTier/aiEngine/aiStyle（真实映射：入门/普通/熟练/高手/大师）；⑥ D 排序三级分组（可加入→我参与→其他），组内按人数/时间/恢复优先级；⑦ F 不可加入房间折叠「还有 N 桌 ▾」，抽 `roomCardHtml` 共用；⑧ C 创建按钮下显示「当前配置：档位·引擎·风格」，配置变更时刷新。
- **验证**：全门禁绿——`npm test` 84/84、契约 20/20、L0 16/16、实验账本自洽；各代理 `node --check` 通过；D/F 分别做了样例房间排序与 DOM shim 折叠快测。
- **上线**：`tools/bump-assets.sh` 升版本 `1796884846128 → 1796887291279`（5 处引用），commit `b9c9ddb` 经 `gitpush` 推送，`muse-release` 一键发布——生产 Fast-forward 到 b9c9ddb、重启、16/16 PASS，线上版本与本地一致（`v=1796887291279`），健康 `roomsActive:4, suspendedRooms:4`。
- **待验收**：真机确认首页顶栏/账户面板、悬浮刷新圈、房间卡信息、排序与折叠、配置摘要的实际视觉与交互。

#### muse-release 版本号检测漏洞修复（14:4x）

- **问题**：本次发布含两个提交——`71c1f54` 改了 `public/app.js`、「三带对规则补正」`34780e6` 在 HEAD。`muse-release` 的 `[2/4]` 只看 HEAD（`git diff-tree HEAD`）是否触及 `public/*`，HEAD 是纯引擎提交 → 判定「无需升版本号」，公网仍是旧 `v=1796882456896`。app.js 走 24h 长缓存，老用户浏览器不会拉新文件，前端交互修复对其不生效（引擎修复在服务端不受影响）。
- **处理**：手动 `tools/bump-assets.sh` + commit（`acfddea`）、二次 `muse-release` 发布，版本升至 `v=1796884846128`（脚本再次自动 bump 并 amend 为 `dca5c90`），16/16 PASS，生产 app.js 已含新代码。
- **根治**：改 `/usr/local/bin/muse-release`——发布前先 `git fetch origin main`，`CHANGED` 从「只看 HEAD」改为检测整个待发布区间 `git diff --name-only origin/main..HEAD | grep ^public/`，版本号仍 amend 进 HEAD（在区间内、随 push 发布即可）。`bash -n` 语法 OK；模拟含 `71c1f54` 的多提交区间能正确检出 `public/app.js`（旧逻辑漏掉的那条），当前已发布状态（区间空）不误升。
- **教训**：多提交一次性发布时，缓存失效判断必须看「区间」而非「最新一个提交」，否则较早提交的前端改动会被静默漏掉、老用户继续吃旧缓存。

#### 掼蛋选牌顺序合法性 bug + 三带对带王口径补正上线（14:41）

- **报障**：用户反馈「选牌不同顺序偶尔显示不同合法/不合法；三个 S 带一对小王重置后又合法」。派 3 路 subagent 调查（引擎链路 / 前端 UI 状态 / 服务端 ack 时序），主控实测复核。
- **根因1（引擎真 bug）**：`identify.js` `detectTriplePair` 取 Map 中第一个出现的点数当三张，`55+66+♥9 百搭` 这类双解牌的 `power` 随输入顺序翻转（5 先→power5、6 先→power6），经 `canBeat` 放大成「管不上/管得上」相反结论。手动出牌顺序固定（myHand.filter），但 20 秒托管走建议 id 数组顺序不固定 → 触发「偶尔」。实测 120 排列确认带王组合恒定 null（原判断「引擎完全顺序无关」是错的）。
- **根因2（交互）**：非法出牌后点牌改选，旧逻辑 `clearSelection()` 先清空全部已选、只亮刚点的那张 → 用户以为还是 5 张在换顺序，实际只提交 1 张，单张当然「合法」。
- **修复**：① 引擎枚举所有(三张,对子)组合取三张 power 最大者（同 power 按自然序），彻底去 Map 顺序依赖；王口径按用户确认补正——三带对可带对小王/对大王（牌点相同=合法对子），禁大王+小王混搭（牌点不同），百搭不可配王（`detectSameRank`+`detectTriplePair` 均拒）。② 前端抽 `clearBadSelection()`，非法改选只清标记、保留已选牌可逐张增删。③ 契约 hash + L0 门禁基线同步（58→64→67）。**口径分歧如实记录**：研究 subagent 认为主流实现「王一律禁入三带对」，但无权威规则明文禁止王对作带牌，字面规则链（对子含王对→三带对带一个对子→禁的是牌点不同）支持用户口径；由用户拍板按字面规则实现。
- **验证**：门禁全绿——`npm test` 84/84、契约 20/20、L0 16/16、实验账本自洽；连对/钢板穷举 2288+7722 组正逆序逐字节比对无顺序敏感。
- **上线**：`71c1f54`（顺序+交互）、`34780e6`（王口径）先后提交，首次 `muse-release` 因版本号检测漏洞（见下条）漏升版本，手动补升后二次发布 `dca5c90`，16/16 PASS、公网版本 `v=1796884846128`。
- **待验收**：真机上复现「同组牌换顺序结论一致」「三带对带对王可出、大小王混搭不可出」。

#### 掼蛋封盘遮罩偏位修复上线（13:41）

- **问题**：用户真机截图（Edge 竖屏 12:59）显示封盘面板挤成左侧窄竖条、「恢复牌局」四字竖排、明显偏位。根因：`table.css` 第 207 行为「盖在水印之上」把 `.paused-mask` 设成 `position:relative`，覆盖了基础块的 `absolute; inset:0`，使其成为 `.table-wrap` grid item 落进左列窄格（`0.9fr`）。
- **修复**：拆开规则——`.paused-mask` 保持 `absolute; inset:0`（铺满牌桌）并单独给 `z-index:40` 盖水印；1 行 CSS 改动 + bump 版本。`npm test` 75/75、各门禁全绿。
- **上线**：`muse-release` 发布，生产 `42dd2cd → 72dca40`（发布时自动再 bump 至 `v=1796881291618` 并 amend），服务重启、16/16 PASS、公网版本=本地磁盘版本。
- **二轮压暗（无效）**：用户再截图反馈位置对了但背景牌桌内容透出、与面板文字叠加。遮罩 `rgba(...,.82)→.96`、`blur(2px)→4px`（发布 `72dca40 → 3733516`，`v=1796881953723`）——**用户反馈没变化**，压暗方向错了。
- **三轮定位真因（层叠上下文）**：透出的内容不是「透过遮罩」，而是 z-index 高于遮罩浮在上面——`.paused-mask` 在 `.table-wrap`（z-index:1）内，而 `.table-anchor`（级数/待压）和 `.self-area`（手牌/按钮）是 `#view-table` 的直接子元素（z-index:2），两者不在同一层叠上下文，遮罩 z-index:40 被限制在 table-wrap 层内盖不住它们。修法：封盘时给 `#view-table` 加 `is-paused` class，CSS 隐藏 `.table-anchor/.self-area`（`visibility:hidden`，含 waiting 分支 remove 防残留）；发布 `3733516 → 3345d01`（`v=1796882456896`），16/16 PASS。
- **价值**：三轮均由用户真机截图驱动，尤其二轮「压暗没用」教训——视觉叠加问题先判层叠上下文、再调透明度；静态 CSS 核对覆盖不到 z-index 跨上下文。补上了③验收时「无真机视觉验证」的缺口。

#### 掼蛋注册登录摩擦收尾上线（③，13:33）

- **背景**：网页版优化四项中推进③（综合体验打磨）。由主控定范围、派 subagent（`workbuddy-local/hy4flash-free`）执行，主控验收+补修+发布。四项：token 失效清理 / 游客转正引导 / 注册首屏减负 / 昵称后置。
- **改动**（4 文件，纯前端）：`app.js` init 的 `/api/auth/me` catch 补清 localStorage token/user + `clearRoomMem`（顺序：先清房间记忆再置空 USER，因其依赖 USER.id）；`enterLobby` 按 `USER.is_guest` 显隐 `#btn-claim-tip`，点击开账户面板并滚动到转正卡片；`index.html` 删注册 tab 的 `#nickname`、加提示条、guest-hint 改轻文案；`style.css` 登录 tab 降视觉权重 + 提示条样式（主控补修 1 行：去掉 `.claim-tip` 的 `margin-left:auto`，避免与 `.user` 的 auto 平分空间让用户名位置偏移）；`account-ui.js` 点击滚动 + 转正成功后隐藏提示条。注册提交不再传 nickname（后端缺省用 username）。
- **验收**：subagent 用 Node vm+DOM 桩无头验证 14/14（token 清理、游客提示显隐、注册载荷无 nickname 等），主控复核全部 diff + `npm test` 75/75、契约 20/20、L0 16/16、账本自洽全绿；版本 bump 至 `1796880899171`（发布时自动再 bump 至 `1796880972463` 并 amend）。
- **上线**：`muse-release`（修好的版本，本地在 main）发布，生产 HEAD `13a656f → 42dd2cd`、服务重启、`verify_deploy.mjs` **16/16 PASS**；公网版本 = 本地磁盘版本 `v=1796880972463`。4 个活跃房靠秒级重连+托管兜底，局面保留。
- **限制**：无真机/浏览器视觉验证——首屏布局、提示条效果仅 DOM/CSS 静态核对，待用户在手机目视确认。
- **协作经验**：subagent（hy4flash-free）能跑完整 4 文件改动并自测、回报，省去手动开会话/复制提示词；但 UI 无实时进度，需靠仓库 diff 变化判断它在跑。主控补 1 行 CSS 修正比重开子代理更省事。

#### 掼蛋对局卡顿/断线体验改进上线（②，13:16）

- **背景**：网页版优化四项中推进②（①移动端适配、④访客分析已完成；③注册登录摩擦待后续）。主控定方案、Flash 会话执行，分两提交落地：`a6a84ce`（A 连接状态可见化 + B 断线清 pending + C 出牌 ACK 回执 + D 网络诊断入口）与 `0ca8109`（ACK 补丁：seq 精确匹配 pending + 拒绝提示去重）。
- **改动**：`platform/ws.js` 单播 `action_ack(seq,ok,error)`（成功/拒绝均回执、兼容无 seq 老客户端）；`public/app.js` 复用顶栏 `#table-status` 显连接态、`onclose` 统一 `clearPlayPending()`、`action_ack` 仅 seq 匹配当前 pending 才解锁计 RTT（过期 ack 忽略）、顶栏「信号」按钮 toast 展示重连/建连/往返统计；`public/table.css` 一条规则不增高；`platform/ws.test.js` +4 条集成测试。资源版本 bump 至 `1796879732001`。
- **验收**：`npm test` 75/75、WS 集成 7/7、契约 20/20、L0 16/16、实验账本自洽全绿；主控逐条复核 diff（RTT 互斥结算不重复、五条解锁路径统一、拒绝提示单一来源）。
- **上线**：`muse-release` 发布，生产 HEAD `eec8764 → 13a656f`、服务重启、`verify_deploy.mjs` **16/16 PASS**；公网 `muse.xilong9.com` 实测 `v=1796879732001` = 本地磁盘版本，16 项断言全过。重启打断 4 个活跃房间连接，靠新代码的秒级重连回房 + 20s 托管兜底，局面保留。
- **踩坑（发布流程缺陷）**：首次 `muse-release` 是**假成功**——gitpush 推的是当前分支 `dev`，而 `deploy.sh` 拉的是 `main`，导致「push 成功、验证 16/16 PASS、但生产代码没更新」（验证脚本只比对生产本地文件与磁盘版本，两者同为旧版故假通过）。靠手动 `git branch -f main 13a656f` + 切 main + gitpush 补救，第二次 deploy 才真更新。已修 `/usr/local/bin/muse-release`：push 阶段除推当前分支外，额外把 HEAD 推到 `origin/main`（三通路兜底），避免再踩。

#### 掼蛋会话外成果主控补验（12:4x）

- **背景**：横屏 v3 之后，会话外继续落地了一批提交（v4 横排平铺、B-005 重接 GitHub、部署 pull 化、verify_deploy 端到端验证、muse-release 一键发布+自动补版），均由用户直接确认推进，未经主控逐项验收。本轮补做只读验收。
- **验收全过**：① B-005 force-push 决策有完整留痕（用户明确授权覆盖 GitHub 63 个断代前提交，`legacy/pre-genesis` tag 留档）；② 本地 dev / origin/main / 生产 HEAD 三方同为 `eec8764`（0/0 无分叉）；③ 实跑 `node tools/verify_deploy.mjs` **16/16 PASS**（no-store、5 处 ?v 一致、线上版本=本地磁盘、5 资源 200+长缓存、健康 ok）；④ 横屏 v4 三特征（横排平铺出牌槽 / `column-reverse` 叠牌 / `--vvh`）均在生产 CSS 中，针对 11:16 真机截图症状修复、changelog 有据；⑤ 发布体系方案 A（喊上线才跑 `muse-release`）已用户拍板并实测。
- **软肋**：横屏 v4 修后无新真机截图确认最终效果（changelog 只记「问题→改动」，无「用户确认 OK」）；纯视觉项代码级验收覆盖不到，待用户方便时补一张微信/Edge 横屏截图确认。

#### 掼蛋一键发布命令 muse-release（12:1x）

- **问题**：前一步已把端到端验证接进 `deploy.sh`，但完整发布仍需「本地 commit → push → ssh 生产 deploy」三串动作，用户要求「尽量自动化，免得每次提醒或手动操作」，回「好的好的」确认做一键化。
- **改动**：新增 `/usr/local/bin/muse-release`（本机 proot，非仓库文件）：cd 仓库 → 工作区脏即拒 → `gitpush`（三通路兜底）→ ssh 生产 `bash deploy.sh`（ff-only + 按需重启 + 16 项验证）。**改过 `public/*` 仍需先手动 `bump-assets.sh`**，脚本靠「线上版本=磁盘版本」断言兜底抓漏。
- **验证**：实跑一次 `muse-release` 全程 16/16 PASS，生产服务未重启（时间戳仍 00:54:34）、7001/7002/timer 全 active；顺带把 dev 分支首次推上 GitHub（`dev -> dev` 新分支，此前只推过 main）；本地/生产 HEAD 仍 `eec8764`、生产 `## main...origin/main` 干净。
- **全自动补版（12:1x 追加，用户要求零手动）**：用户指出「bump-assets 仍需手动」不合自动化预期，`muse-release` 改为自动补版——检测 HEAD 是否改了 `public/*`，若改了就自动跑 `bump-assets.sh` 升号并 `git commit --amend` 并入同一提交，再 push+部署+验证。隔离 git 仓库 clone 实测：改 `public/table.css` 后跑一键命令，版本号 `1796873134014 → 1796876252261` 自动并入 HEAD（`git diff-tree` 显示 index.html + table.css 同提交，工作区干净）；无 public 改动时不误触发。至此真正零手动：`改代码 → commit → muse-release`。
- **发布触发约定（方案 A，用户 12:2x 确认）**：用户追问「喊上线时会不会自动跑」，明确三方对比——A 会话触发（听到「上线/发布」即运行 `muse-release` 并回贴 16 项验证）/ B 定时自动发布 / C webhook 触发。**用户选定 A**。理由：B/C 会把未验收代码推上线、且重启会打断进行中的对局，风险大于收益；A 保留「何时上由用户决定」这道闸。**若将来要 B/C，须用户重新拍板并写明回滚与对局保护。**

#### 掼蛋部署端到端验证自动化：verify_deploy.mjs 接入 deploy.sh（12:0x~12:1x）

- **问题**：版本号破缓存机制（HTML no-store + 静态资源 ?v= 时间戳 + max-age=86400）每次部署靠人工查头部确认，用户要求「尽量自动化，免得每次提醒或手动操作」。
- **方案与改动**：本地 `eec8764`（新增 `tools/verify_deploy.mjs`、改 `deploy.sh`），GitHub 和生产 ff-only 到同哈希。脚本纯 HTTP 断言 16 项：入口 200、HTML no-store、5 处 `?v=` 一致、资源齐全、线上版本=本地磁盘版本、5 个资源各 200 + max-age=86400、健康接口 ok；`deploy.sh` 末尾自动调用（公网入口 `https://muse.xilong9.com`），任一失败 exit 1。
- **验证**：本机直跑 16/16 PASS；生产上跑 `bash deploy.sh`（无代码变化时跳过 pull/重启，只做健康检查+端到端验证）同样 16/16 PASS；三方 HEAD 同为 `eec8764`，服务未重启（时间戳 00:54:34）、7001/7002/timer 全 active、生产工作区干净。
- **效果**：以后每次 `deploy.sh` 都自带「版本号是否生效」的端到端检查，无需人工提醒；改 `public/*` 仍需先跑 `bump-assets.sh` 换号（脚本会校验线上版本=磁盘版本，能抓到漏换号）。

#### B-005 掼蛋 muse-games 重接 GitHub，生产发布改 pull 式（11:4x~11:5x）

- **背景**：12-05 genesis 断代后本地 dev 为全新历史根、无 remote；GitHub `heart5/muse-games` main 停在断代前 `39afa20`，与本地 62 个提交无共同祖先。今日用户说「基本够用，下一个」并选 B-005，随后明确回复「确认重接」授权 force push（覆盖 GitHub 旧史属不可逆操作）。
- **执行**：本地 `git remote add origin` → `git push --force origin dev:main`（+ `39afa20...cc2c837 dev -> main (forced update)`）；生产 HCX 工作区零改动已先核对，`git fetch origin main` 后 `git reset --mixed cc2c837` 对齐（**只改分支指针、不动文件，服务未重启**，避免重启打断 4 个活跃房间）；随后本地把 `deploy.sh` 改为 pull 式（fetch + ff-only + 健康检查，工作区脏即拒、无依赖安装、不碰 7002），commit `d8b2b23` 并正常 push，生产 `git merge --ff-only` 到同一哈希。
- **验证**：本地 / GitHub / 生产三方 HEAD 同为 `cc2c837`（部署脚本提交后同为 `d8b2b23`），`git ls-remote` 与 API `pushed_at` 已更新；GitHub 仓库公开、182 个跟踪文件扫查无凭据/私钥；旧 GitHub tip `39afa20` 对象本地仍在，`legacy/pre-genesis` 标签保留断代前旧史。生产工作区干净、上游 `main...origin/main`、服务 active 且启动时间戳仍 00:54:34（未重启）、health ok、页面版本号仍是 v4 的 `1796873134014`、7002 与游客 timer 未碰。
- **风险落地**：GitHub 上 63 个断代前提交已被覆盖（用户明确授权）；生产机 `git ls-remote` 与 fetch 实测可达，直连失败时保留 tar 直传兜底，不为 push 卡部署。

#### 掼蛋横屏 v4：解拥挤 + 按钮重排（11:26，纯静态，无需重启）

- **问题**：v2 上线后用户再反馈三点（11:07/11:16 真机截图）——①竖屏「百搭」角标偏大；②横屏对手出的牌（A444/333）竖着叠成一长列，把徽章/待压/倒计时挤成一团；③横屏按钮安排不合理。用户明确偏好：不要（高频）居中好点、提示缩小靠边、出牌主操作突出，三按钮不等宽。
- **改动**：本地 `cc2c837`（仅 `table.css` + `index.html` 版本号）→ 生产 `a57837d`。三处：竖屏块加 `.lvmark { font-size: cw*0.20 }`（百搭 5.5→4.2px）；横屏左右出牌槽从 `column + rotate(90deg)` 竖叠改为 `row` 横排平铺（6 张牌高度 117px→24px，解拥挤）；横屏按钮网格改 `0.8fr/1.1fr/2fr` = 提示(小、12px 靠左) / 不要(居中、14px 略强调) / 出牌(右置 15px 大热区)。`?v=1796871673094 → 1796873134014`。备份 `~/muse-predeploy-v4-20261210-1126.tgz`。
- **核算**：横屏左右槽横排后不再吃纵向预算；手牌列高 65px < 73px 上限；CSS 括号平衡、npm test 71/0。
- **验证**：版本号一致、`table.css` 200 + `max-age=86400`、health ok、服务 active 未重启（时间戳仍 00:54:34）、7002 与游客 timer 未碰。
- **待验**：真机横屏看拥挤是否解除、按钮新布局是否顺手；竖屏百搭是否顺眼。若横屏仍不理想，剩余备选是动 JS 的扁平手牌（回归成本高，需用户确认）。

#### 掼蛋横屏手牌微调 v2（11:01，纯静态，无需重启）

- **问题**：牌角修复上线后用户再反馈两点——同点数叠列最下面那张（K 下方）花色仍被压；「百搭」角标字太大；「提示/不要」太贴屏幕左边。
- **改动**：本地 `9648a07`（仅 `table.css` 横屏块）→ 生产 `ffb195e`。三处：叠压 `-0.55 → -0.45`（露出 45%→55%，点数+花色完整露出，列高 65px < 上限 73px）；角标 `.lvmark` 横屏 `cw*0.26 → cw*0.22`（约 3.7px，「百搭」收小）；按钮排网格 `auto auto 1fr 1.6fr` → `1fr auto auto 1fr 1.4fr`（hint/pass 往中间靠、不贴左、与出牌留空）。`?v=1796871230392 → 1796871673094`。备份 `~/muse-predeploy-handfix2-20261210-1101.tgz`。
- **验证**：版本号一致、`table.css` 200 + `max-age=86400`、health ok、服务 active 未重启（时间戳仍 00:54:34）、7002 与游客 timer 未碰；CSS 括号平衡、npm test 71/0。竖屏/桌面/app.js 零改动。
- **待验**：真机横屏再确认三点——K 下花色是否露出、百搭是否顺眼、按钮是否不再贴左。若同点数列叠压仍有遮挡，下步才考虑「扁平手牌」动 JS 方案。

#### 掼蛋横屏手牌牌角修复（10:54，纯静态，无需重启）

- **问题**：v3 上线后用户真机反馈「牌缩小、花色压住看不见」。回源定位不是尺寸问题——v3 横屏块把 `.myhand .hgroup` 覆盖成 `display:block`（从上往下叠，露出无内容的牌顶），叠压 `-0.7`（只露 30%），把带「点数+花色」的牌角整片压住。
- **改动**：本地 `0037a3c`（仅 `table.css` 横屏块：`hgroup` 显式恢复 `column-reverse` 让牌角在下、从上往下叠压露出；叠压 `-0.55`（露 45%）；cw 系数 0.061→0.065（约 17px）字更大）→ tar 直传生产 → 生产 `f4e9692`（只 commit 不 push）。`?v=1796870313356 → 1796871230392`。备份 `~/muse-predeploy-handfix-20261210-1054.tgz`。
- **核算**：4 张同点数列高 = 17×1.45×(1+3×0.45) ≈ 58px < 手牌上限 73px，27 列宽 485px < 788px，不会挤到「确定还贡」按钮。竖屏/桌面/app.js 零改动。
- **验证**：版本号命中且一致、`table.css` 200 + `max-age=86400`、health ok、服务 active 未重启（时间戳仍 00:54:34）、7002 与游客 timer 未碰；CSS 括号平衡、npm test 71/0。
- **待验**：真机横屏再看花色/点数是否清晰、牌角是否露出、按钮是否不被挤。若仍不理想，下步备选「扁平手牌（每点数一张标 ×N，动 JS）」但回归成本高。

#### 掼蛋横屏适配 v3 部署（10:41，纯静态，无需重启）

- **背景**：横屏 v2（`457417b`）上线后真机截图仍乱——微信 webview / Edge 横屏原生工具栏占顶部一大块，进贡横幅压桌面、手牌偏大占半屏、底部按钮与手牌叠。根因：`100dvh` 在 webview 里大于真实可视高；且 v2 注释宣称的「手牌折叠 .folded」全库未实现。
- **改动**：新会话产出本地 `81e7d07` → tar 直传生产 → 生产 `f6f3d8b`（只 commit 不 push）。`app.js` 新增 `visualViewport.height → --vvh`（含 resize/scroll 监听，回退 innerHeight/100dvh）；`table.css` 横屏块按 `--vvh` 做 788×262 高度预算（顶栏 24 + 牌桌中心 92 + 进贡 20 + 倒计时 14 + 手牌 72 + 按钮 38 = 260 ≤ 262），手牌改 27 列单排 + 同点数叠牌计入、进贡横幅独立 20px 行、锚点 top 38%、删 folded 空头注释；竖屏/桌面零改动。`?v=1796868278873 → 1796870313356`。备份 `~/muse-predeploy-hscroll-v3-20261210-1041.tgz`。
- **验证**：生产版本号 curl 命中且 5 处一致、`/app.js?v=…` 200 + `max-age=86400`、HTML `no-store`、`/api/health` ok、服务 active（`ActiveEnterTimestamp` 仍 00:54:34，未重启）、7002 未碰、游客清理 timer 仍 active。代码级：CSS 括号平衡、app.js `node --check`、npm test 71/0。
- **待验**：v3 真机目验（微信/Edge 横屏各一张截图），重点看进贡横幅是否仍压桌面、底部按钮是否完整可点、手牌是否可点选不重叠。

#### 掼蛋陈年游客清理定时任务上线（10:24，systemd timer）

- **背景**：`tools/guest-sweep.mjs`（`cc038e3` 开发）自 755cbbf 部署后一直是手动跑，未上定时。原脚本头注释按「生产机无 crontab」假设写了 crontab 推荐行，其中家目录 `ubuntu`、日志 `/var/log` 两处与生产实况不符（生产家目录 `baiyefeng`、对 `/var/log` 无写权限、且 HCX 实际有 crontab 并 active）。
- **决策**：用户选择 systemd timer（与 `deploy.sh` 服务风格一致、不改系统 crontab、日志走 journald 绕开权限）。未改生产 crontab（复查确认无 sweep 行）。
- **改动**：本地 dev `fd67708` 把脚本头注释改为 systemd timer 说明（修正路径/日志）→ tar 直传生产 → 生产 `9046e46`（只 commit 不 push）。新建 `/etc/systemd/system/muse-guest-sweep.service`（`Type=oneshot`, `User=baiyefeng`, `WorkingDirectory=~/Codebase/muse-games`, `ExecStart=/usr/local/bin/node tools/guest-sweep.mjs --go`）+ `muse-guest-sweep.timer`（`OnCalendar=Mon 04:00`, `Persistent=true`），`systemctl enable --now`；备份 `~/muse-predeploy-sweepdoc-20261210-1023.tgz`。
- **验证**：`list-timers` 下次触发 `Mon 2026-12-14 04:00 CST`，timer enabled+active；手动 `systemctl start muse-guest-sweep.service` → `exit 0`、GO 模式、游客总数 1/陈年 0/将删 0、未写库、日志进 `journalctl -u muse-guest-sweep.service`；`muse-games` 仍 active 未重启（`ActiveEnterTimestamp` 还是 00:54:34）、7002 未碰。
- **经验**：实现期写在脚本注释里的「环境假设」（crontab 有无、家目录、日志权限）上线前必须回源实测；本次两处假设都错，靠部署前侦察拦住。

#### 掼蛋大厅「刷新」按钮改进部署（10:06，纯静态前端，无需重启）

- **问题**：刷新按钮链路本来是通的（发 `list_rooms` → 服务端 `rooms` 回包 → `renderRooms`），但房间列表早由服务端 `broadcastRoomList()` 在每次房间状态变化时自动推送（建房/加入/解散/封盘/恢复/开局/终局共 12 处），WS 连上也会立刻推一次，所以手动刷出来的数据几乎永远一样；且点击后无任何反馈，且漏刷「我的战绩」。用户体感「刷新没用」。
- **改动**：本地 dev `1cc0551`（`app.js` 刷新处理改为房间/排行榜/战绩三页签全量重拉，按钮变「刷新中…」+ 700ms 防连点 + toast「已刷新房间、排行榜和战绩」；`index.html` 加 `lobby-updated` 同步时间戳；`style.css` 加时间戳样式）→ tar 直传生产 → 生产 `92ea0db`（只 commit 不 push）。`tools/bump-assets.sh`：`?v=1796841296657 → 1796868278873`。备份 `~/muse-predeploy-refresh-20261210-1006.tgz`。
- **验证**：版本号 curl 命中且 5 处一致、`/app.js?v=…` 200 且 `max-age=86400`、HTML `no-store`、`/api/health` ok、服务 active（`ActiveEnterTimestamp` 仍 00:54:34，未重启）、7002 未碰。真机点击效果待用户目验。
- **经验**：「按钮看起来没用」先查链路是否通，再查是否与自动推送重复、是否有反馈；本次属于冗余 + 零反馈，不是逻辑错误。

#### 掼蛋移动端适配部署（03:47，纯静态前端，无需重启）

- **改动**：本地 dev `fedd4ef`（竖屏 820px + 横屏 480px 双媒体查询块，+224 行）→ tar 直传生产 → 生产 `457417b`（只 commit 不 push）。3 个静态文件（index.html/style.css/table.css），HTML no-store + `?v=1796841296657`。备份 `~/muse-predeploy-mobile-20261210-0347.tgz`。
- **验证**：生产版本号 curl 命中、服务 active（未重启）、健康 ok、7002 未碰。竖屏此前用户真机确认正常；横屏 v2 是像素分析定参后的版本（实测横屏页面可用高仅 ~310 CSS px、浏览器工具条占 ~1/4 屏；旧版手牌带占 87c、按钮排被推出视口），部署后待真实网络环境目验。
- **架构答疑**：游客认回上次 = localStorage token（30d，不续期）+ 启动 `/api/auth/me` 验签查 sessions。同浏览器 30 天内自动认回；到期/换浏览器/清 localStorage 则新建号（旧号由 guest-sweep 清）；游客密码随机不下发，跨设备保号只能 claim 转正。

#### 掼蛋首屏登录精简：一键试玩（游客账号）+ 转正 + 陈年游客清理（00:0x~00:4x）

- **背景**：微信小程序路线调研后搁置（个人主体无牌类类目/版号冻结），转而优化网页版首屏：登录/注册/邮箱三 tab 挡在游戏前，新用户没玩到牌就先被要账号。主控会话（本会话）规划，执行由两个 Flash 轻量会话完成，主控逐 diff 验收。
- **改动一（`ac44e34`）**：`users` 加 `is_guest` 列（db.js inline migration）；`POST /api/auth/guest` 建游客账号（随机名+随机密码，JWT/session 与 register 完全同构，与正式玩家同池对战）；`POST /api/auth/claim` 游客转正（事务内唯一性终检，用户名可改，返回**新签发 token**）；前端「⚡ 一键试玩」主按钮 + 账户弹窗游客态转正卡；登录成功路径复用 `clearRoomMem()` 防串房守卫。auth.test.js +5 用例。
- **验收修缺陷**：Flash 会话漏了 `is_guest` 下发——`/api/auth/me` 与 account.js `publicUser` 都没带该字段，游客**刷新页面后**（app.js 用 /me 响应覆盖全局 USER）转正卡会消失。主控补两处字段并复测。教训：涉及"字段被 localStorage 兜底"的设计，必须验证**刷新后兜底链是否仍成立**。
- **改动二（`cc038e3`）**：`tools/guest-sweep.mjs` 陈年游客清理（默认 dry、`--go` 真删）。判据回源核实：`MAX(sessions.last_seen)` 无则 `created_at` 距今 >30 天 且 `is_guest=1`（last_seen/created_at 均为 `datetime('now')` 文本，julianday 口径一致）；有对局史（match_players 命中）整号保留；单事务回滚 + is_guest 守卫 + schema 自检。验收时主控用四账号种子库全流程复跑通过。crontab 推荐行在脚本头注释，未上生产。
- **状态**：本地 dev `ac44e34`、`cc038e3` 两个提交，**已部署生产**（01:0x 验收）：生产 git `755cbbf`、systemd 重启 00:54:34、`muse.db` 自动补 `is_guest` 列（4 生产用户无损）、`/api/auth/guest` 冒烟通过（冒烟游客已清）、`guest-sweep` dry 生产库正常、7002 测试实例未受扰；备份 `~/muse-predeploy-20261210-0054.tgz`。sweep 定时任务未上生产 crontab（脚本头注释的推荐行含 `ubuntu` 路径错误，将来上线时改为 `baiyefeng`）。部署环境提示词修正：生产家目录是 `baiyefeng`（非 `ubuntu`），生产库走默认 `data/muse.db` 无 DB_PATH 覆盖。

### 2026年12月9日

#### 掼蛋生产部署：A/B 阶段全量成果上线 + 服务重启（23:1x~23:3x）

- **背景**：本地 A/B 模块化重构全量成果（A1~A4 + B1~B5 + collect 三修 + 报告合并）需同步生产。调查发现三条线：GitHub origin/main 是 11-28~12-01 废弃旧历史（genesis 12-05 有意断代），本地 dev 是当前主线，生产停在 12-08 `c2acea3`；放弃走 GitHub（会混淆引擎代码），改用项目成熟的 tar 打包直传生产。
- **改动**：本地 dev 提交 `bac1257`（A/B 全量成果）→ 打包含 22 个运行相关文件（docs 6 篇不同步，用户定）传生产 → 生产侧备份 `muse-predeploy-20261209-2317.tgz` 后解包 → 补传 7 篇正式报告到 `~/Codebase/reports`（账本 report 字段校验依赖，修正了照搬本地 `MUSE/guandan` 路径的失误）→ 生产 git commit `ea6bc7b`（heart5 身份，工作区干净）。
- **验证**：生产侧契约 20/20、L0 16/16、账本 strict 23 条、确定性 12/12 全绿；本机 baseline 40 局 47.5% PASS（权威 45.7%±5，diff 1.8，err=0，codeHash `bac1257`）——生产机无 dsh-cluster 包，baseline 历来在本机 proot 跑，非生产侧验证失败。
- **重启**：23:33:32 强制重启 7001（用户确认接受打断：重启前 1 未完成对局/3 活跃/3 封盘）；新进程 `1029786` 启动于 23:33:32、systemd Main PID、占 7001、健康 ok；孤儿对局重启后自动清 0；旧孤儿进程 `136575`（运行 1 天 9h）按 PID TERM 清除，仅剩新实例。
- **注意**：生产 git 与本地含 docs 的 `bac1257` 历史不同（生产只同步运行代码）；生产默认 git 身份 heart5（按用户确认）；同步包/备份临时文件在 `~/muse-*20261209*.tgz`，可择机清理。

### 2026年12月8日

#### 掼蛋 P1 引擎重塑全程收尾：立标尺→中性判据→风格参数实证→去历史包袱（01:5x~14:2x，dev+prod 双端上线）

- **背景**：P1「彻底重构、趁机去历史包袱」立项，三阶段（阶段0立标尺→阶段1 rollout 内部增强→阶段2贡还上移，阶段2已于前次完成）。本次主控会话只出提示词、新会话执行，一项一变更。
- **阶段0 门禁全绿**：480 局配对镜像重验 **45.6%±5**（权威 45.7，diff 0.1，games 实到 480/480）；400 对空对照 **51.7%**（207:193，落 46.5~53.5，工具无偏）；382 条真人样本产出弱点清单（`reports/P1-stage0-weakness.md`）——46.6% 与人类完全一致，头号弱点 suggestPlayFail_aggressive 14.9%（一有机会就炸）。
- **阶段1 第一轮（rollout）判中性不接入**：`cheapMove` 领出补多牌齐出分支（`e03bdf3`，`GD_ROLLOUT_MULTI` 默认关），400 对 A/B **精确 50.0%（400:400）**，落 ±3.5 带内→按门禁判中性。归属自检曾报「互补和 95%」，查为统计口径 bug（`rateEven+(1-rateOdd)` 是两个条件概率错加），`be993b9` 修正为 `rateEven+rateOdd` 后复跑 **100.0%** + 归属探针双✅——**95% 从来不是对局问题**。
- **阶段1 第二轮（风格参数）实证收益**：换正确层——弱点是 tier2（`bombFloor: 0.45`，ai.js 启发式，不碰 MCTS）的参数问题而非引擎 bug。同口径 382 样本复验（`reports/P1-stage1b-bombfloor-verify.md`）：0.45→0.8 使 aggressive 弱点 **48→26（-46%）**、22 条直转 exact_match、总吻合率 41.1%→46.6%（+5.5pt）、suggestPassFail 仅 +5（1 条真退化 0.26%）；与 McNemar 16:1 p<0.05、单旋钮 A/B 46.9% 强度中性三方印证。落 `82c8a98`（capabilities.js + ai.js 两处同步改 0.80），集群门禁：tier2 自对打 800 局 **49.8%**（中性）、480 局基线 **47.7%**（diff 2.0，无隐性耦合）。集群 4 节点在线（Pixel6Pro 离线被正确跳过且局数补足）。
- **去历史包袱（架构评估后执行）**：生产路径 14 个 `GD_*` 开关评估后，方案 A「还债」+ B「立规」——删两个已定论开关 `GD_ROLLOUT_MULTI`（中性）/`GD_BOMB_TIMING`（负收益 45.4%）：`c2acea3` 净删 52 行，删前删后 20 组同 seed **逐字节一致**（签名哈希 `20b3a11e` 相同），`arena_core.mjs` 默认 flag 名改 `GD_X`；新建准入退役规范 §十一（`b23b529`，新开关须登记+默认零变化+禁模块级 const 缓存以免 A/B 静默失效；中性/负收益须限时退役）。结论报告 `reports/P1-switch-prune.md`。**未回头搬存量开关**——B 的迁移要动一片 P-1 文件、风险高，改为对新开关立规。
- **门禁拦截 3 次（均为好事）**：契约哈希漂移 ×2（`e03bdf3` 与 `82c8a98` 都漏更契约，铁律 13 生效，补记 `08dd1de`）；铁律 6 活跃房间 ×1（重启前查 WS 连接=0，确认 11 个 roomsActive 全是历史封盘僵尸房——7001 最后 12-07 12:38、7002 12-06 04:07，才放行重启）。
- **上线**（分三次，均 dev/prod 同 hash/tree、worktree clean）：`08dd1de`（tier2 改值+契约）→ `c2acea3`（删开关，TREE `5851e03`）；prod 契约 20/20 + deploy safety 全过 + npm test exit 0；7001/7002 重启后 active、封盘 1/10 恢复、零错误。`codeHash: be993b9` 疑点已排除——baseline.mjs:49 取本机 git HEAD，480 局分发到集群独立 checkout 跑，commit 与跑完同一分钟。

#### 掼蛋落实架构审计12条：JWT/鉴权加固+门禁进CI+工厂门面（01:3x，dev+prod 双端上线）

- **背景**：外部模型单独开会做掼蛋工程审计（`guanlan-07-audit.md`，141 行），分"必须补"5 条 + "建议优化"5 条。逐条实证评估后落实（部分核查推翻/驳回），一件一件确认。
- **改动**（dev/prod 同 hash/tree `69a4bf6`/`b719adc`）：① `auth.js` 加 `assertProdSecret()`，生产 secret 缺失/默认/<32 即 exit(1)；② `/api/me` 改走 `requireAuth` 统一鉴权（含会话校验）；③ 三道门禁分层——`npm test`=单测+契约+L0模块(1.2s)，`npm run test:full` 追加确定性(78s)；④ `ws.js` 加消息大小(16KB)+频率(30/s)上限（env 可配）；⑤ 新建 `games/guandan/index.js` 门面，平台4文件7条import收敛；⑥ `engines.node >=18`→`>=22.5`；⑦ `/api/health` 加房间/封盘/引擎字段。新增 3 测试文件（auth 5 项/ws 3 项/部署安全门禁）。
- **核查推翻**：审计说 node_modules 6.3GB→实测 7.9M；`.bak-*` 建议加 gitignore→早已有。驳回 HANDOFF 自动注入 commit（破坏快照语义）；工具分四组不迁移（33 处引用，npm test 分层已满足诉求）。
- **生产配置**：7002 测试服务原本 `NODE_ENV=production` 却无 JWT_SECRET（跑在默认 secret 上），补 drop-in（64 字节）并重启验证；7001 原有强 secret 无需动。
- **验证**：双端 `npm test` 全绿（63 项+契约20/20+模块16/16）、`test:full` 确定性12/12；prod 重启两端成功，封盘 1/10 完整恢复失败 0，`assertProdSecret` 两端通过；health 新字段实测正常。未跑 baseline（非引擎逻辑改动）。

#### 掼蛋跨机集群调度切到公用件 dsh-cluster（00:5x，仅 dev，未动线上服务）

- **背景**：跨机跑分调度器从掼蛋项目内 `tools/cluster.mjs` 抽成跨项目公用件 `/root/workspace/dsh-cluster/`（2026-12-07 抽包+双验证）。本会话只做业务侧调用切换，不动线上服务。
- **改动**（dev `0e1727c`，双端同 hash/tree `2b31585`）：`tools/baseline.mjs` 默认改调公用件 `bin/cluster.mjs`，新增 `--cluster-bin <path|legacy>` 与 `DSH_CLUSTER_BIN` 回退开关；老 `tools/cluster.mjs` 标 deprecated 保留；更新 L1-HANDOFF/guanlan-04/INDEX/guanlan-06。业务代码 worker/arena_core 零改动。
- **验证**：v1（既有）+ v2（本轮补）240 局新旧包逐位一致；40 局 baseline 新旧逐位一致；480 局正式门禁 45.6% PASS（权威 45.7%，偏差 0.1）；`GD_V2_COMPO=0/1` 对照证实 env 透传生效。9 次跑分记账到 `docs/cluster-usage.jsonl`（累计 12 行）。
- **注意**：公用件 `config/nodes.json` 本轮被另一会话加了「腾讯云TC」节点、`lib/lock.mjs` 文件锁；本会话用 `--lock-wait 900` 排队未抢锁。掉线节点份额**不补局**，门禁须核对 JSON `games` 字段。报告 `reports/P1-cluster-switch-report.md`。

### 2026年12月7日

#### 掼蛋贡还逻辑上移 L0 基础设施（23:25，HCX muse-games 7001/7002 重启）

- **背景**：用户要求把贡还操作彻底抽成 L0 级基础设施，P1/P2 两个引擎（v1 磐石 / v2 谋定）重构在所不惜。此前贡还逻辑分散在 `game.js` / `v2/trib.js` / 两个引擎 / 线上 ws.js / 离线 arena_core，且 arena_core 错误地拿普通出牌首张当还贡牌。
- **改动**（dev `bb203a8`，双端同 hash/tree `8fc8c25`）：新建 `games/guandan/tribute.js` 作为贡还唯一逻辑来源（规则校验/强制选牌/兜底/三原则策略/状态推进/引擎统一口）；game.js、v1/v2 引擎、arena_core 全部转调；`v2/trib.js` 留 shim；契约 19→20 项。行为逐字节等价（50 组 submitTribute 对照 + 200 组选牌 PASS），v1 默认行为零变化；A/B 200 对 49.5% 中性不默认开启。
- **门禁**：契约 20/20、模块 16/16（identify 58/58）、确定性 12/12、平台 79/79、风格轴 29/29；baseline 480 局 45.5% PASS（偏差 0.2）。
- **上线**：重启前核对未完成对局=0；同步后双端 HEAD/tree 一致，静态门禁绿灯；23:24:57 重启 7001/7002，新 PID 3824123/3824124 启动时间晚于提交，两端 `/api/health` ok。生产 env 无 `GD_V1_TRIBUTE`（默认关，符合预期），`GD_CAPTURE_STYLE=1` 保留。

#### 掼蛋出牌展示统一排序（14:5x，HCX muse-games 7001 重启）

- **背景**：用户反馈出牌展示的牌是散乱的、没有顺序。根因是渲染直接按服务端下发的点选顺序 `p.cards.map(miniCard)` 画牌，没有像手牌那样排序。
- **改动**（dev `4d905d0`，双端同 hash/tree `e2ab68b`，58/58 测试通过）：新增 `orderedCards()` 复用手牌 `groupHand` 排序规则（点数从大到小、同点数按花色），应用到三处展示——三家出牌槽、终局摊牌、我自己的出牌。纯展示层，不动游戏逻辑。
- **上线**：备份 `~/muse-predeploy-sort-20261207.tgz`；同步后遇 1 局进行中对局（14:00 开始），按规则**不擅自重启**，经用户确认改为等对局结束后自动重启。实际等 70 分钟仍未结束，核查发现 `match #259`（room_1）是**陈旧残留**（玩家实际在 room_2 打，最近一局 15:02 正常结束），遂于 15:13:57 重启生效：健康 ok、静态版本号 `1796626476509`、`orderedCards` 已上线，双端 HEAD/tree 一致（`4d905d0`/`e2ab68b`）。
- **遗留**：生产库 `matches` 表 `id=259` 一条 `ended_at is null` 的陈旧记录未清理（只读核查，未改动数据）。

#### 掼蛋 AI 设置精简并入顶栏（13:42，HCX muse-games 7001 重启）

- **背景**：用户觉得上一版单独一排 AI 设置条太重，占有限视觉空间；要求简化后放到「第几局」后面，并兼顾窄屏。
- **改动**（dev `dba8803`，双端同 hash/tree `3d7408`，58/58 测试通过）：删掉整排 `.table-settings` 条，改为顶栏「第几局」后一枚胶囊摘要「·档位·引擎·风格」，点击进账户设置面板（非房主只读提示）；顶栏自身收紧间距、字号。窄屏渐进隐藏：`≤540px` 隐引擎、`≤430px` 隐风格+进一步收紧、`≤360px` 隐状态文字、`≤700px` 高再压顶栏高度。
- **上线**：备份 `~/muse-predeploy-ui-mini-20261207.tgz`，未完成对局=0，`git commit-tree` 复现同 hash，`muse-games.service` 重启后健康 ok，静态版本号 `1796622083418`，HTTP 首页确认新元素生效、旧条已移除。

#### 掼蛋界面三处调整上线（13:24，HCX muse-games 7001 重启）

- **背景**：用户反馈三点界面问题——主打方怕误点出牌、AI 陪练时设置藏太深、选不合五法的牌后要重置再重选。
- **改动**（dev `cee2bb2`，双端同 hash/tree `f30c04b`，58/58 测试通过）：① 出牌排改固定网格（提示/不要/出牌，出牌恒占最右大热区），自己头像移到按钮上方；② 有 AI 牌手时牌桌顶栏下显示「级别/设定/引擎/风格」条，点击进账户面板对应设置页（非房主只读）；③ 非法出牌保留已选牌并亮「重选」，成功/不要/换手才清选择。
- **上线细节**：生产端此前落后一个 docs 提交（b1f08ba），为保持双端历史一致，用 `git commit-tree` 依次复现 `cce904e`、`cee2bb2` 两个相同 hash；同步前备份 `~/muse-predeploy-ui-20261207.tgz`，重启前确认未完成对局=0；顺便把 index.html 静态资源版本号 `?v=1796549406645`→`1796620897386`（否则浏览器缓存导致改动不可见）。
- **验证**：生产 HEAD/tree 与 dev 完全一致，工作区干净；`muse-games.service` 重启后 `HEALTH ok`、进程 13:24:39 启动；HTTP 首页含新元素且版本号已更新。

### 2026年12月3日

#### 掼蛋待压提示与倒计时条重叠（21:0x）

- **问题**：去掉倒计时色块后视觉跳动没了，但用户发现待压提示（"明察秋毫4：4张炸弹"）和手牌区倒计时条（"托管倒计时16s"）叠在同一行、文字糊在一起。
- **修复**：桌心锚点 `top:46%→40%`，簇内我出的牌 `34→28px`、待压提示 `70→58px`，整体上移与手牌区拉开。版本 `1796302623913 → 1796302902511`，备份 `table.css.bak-overlap-20261203-210155`，重启后 health 200。

#### 掼蛋倒计时条去掉色块闪现（20:5x）

- **问题**：倒计时条高度虽已固定占位不顶动布局，但整块深色药丸底 `rgba(0,0,0,.28)` 出现/消失时突然闪现，看着像手牌区在晃。
- **修复**：去掉深色底改 `background:transparent`，用 `opacity` + `transition:.28s` 淡入淡出，文字加 text-shadow 保可读；18px 固定占位不变。版本 `1796302233300 → 1796302623913`，备份 `table.css.bak-cdbar-20261203-205716`，重启后 health 200。

#### 掼蛋手牌排序稳定化 + 百搭置顶（20:5x）

- **问题**：手牌同点数组内花色沿用服务端发牌原始顺序，每次发牌都不同，看着乱；红桃级牌（百搭）在级牌组内位置随机，一旦排到叠列下半就被压住，右上角「百搭」角标看不见。
- **改动**（HCX `muse-games/public/app.js`）：`groupHand()` 排序加第二关键字 `suitSortVal`——组内按固定花色序 ♠→♥→♣→♦，红桃级牌返回 9 排到组内最后（`column-reverse` 下即视觉最上层），角标始终露出。纯展示层，不影响选牌/出牌。版本 `1796299012872 → 1796302233300`，备份 `app.js.bak-handorder-20261203-205034`，jsdom 验证组序与百搭置顶通过，重启后 health 200。

#### 掼蛋摊牌横躺竖叠统一（19:5x）

- **改动**：终局摊牌时左右两家的牌从「横排」改回与出牌一致的「横躺竖叠」（`.reveal` 沿用 rotate±90° + column），「摊牌」标签改绝对定位挂在牌堆上方不打乱竖叠。版本 `1796298627469 → 1796299012872`，备份 `public/*.bak-revealorient-20261203-195704`，重启后 health 200。

#### 掼蛋左右出牌堆垂直居中（19:5x）

- **问题**：左右横躺叠放的牌堆相对徽章偏下——左右槽 `top:0` 从锚点线向下堆，没有以中心线为轴。
- **修复**：`.play-left-slot/.play-right-slot` 加 `transform: translateY(-50%)`，整叠牌以桌心水平线垂直居中，牌多牌少都不偏；终局摊牌横排同理。版本 `1796298302081 → 1796298627469`，备份 `public/*.bak-vcenter-20261203-195038`，重启后 health 200。

#### 掼蛋四项修正：角标缩小 / 徽章固定 / 左右牌横躺镜像 / 摊牌亮桌心（19:4x）

- **问题**（用户实机截图+反馈）：①桌面 mini 牌上「级/百搭」角标仍太大；②徽章会随谁出牌而动；③上家/下家的牌竖着叠，用户要「牌面转90°横躺、向下叠」，且左右叠压方向必须镜像相反；④终局摊牌还留在各头像下，应亮到桌心。
- **改动**（HCX `muse-games/public/`）：①mini 角标 5px→3.5px（百搭 3px），去背景边框只留角上小字+白描边；②左右出牌槽从 `.level-center` 行内移出、改为锚点层上独立绝对定位（`right/left: calc(50% + 108px)`），徽章宽度恒定不再被出牌挤动；③左右槽 `flex-direction:column` + `.mini transform:rotate(90deg)`（左）/ `rotate(-90deg)`（右），镜像叠压，负 margin 向下压；④终局 `revealedHands` 渲染到桌心四向槽（加「摊牌」标签），从 `seatBlock` 移除，座位下不再重复；摊牌时左右槽恢复横排不旋转。
- **部署**：版本 `1796297545527 → 1796298302081`；备份 `public/*.bak-fix4-20261203-194523`；jsdom 验证徽章行纯净/左右槽归属/角标/终局摊牌到桌心/无重复 ID；重启后 health 200。

#### 掼蛋牌桌锚点层重构：徽章固定 + 左右出牌贴徽章 + 缩小角标（19:3x）

- **问题**（用户实机截图）：①级数徽章仍漂移——挂在 `.table-wrap`（`flex:1`）里，高度随手牌/计时条变化，`top:50%` 跟着动；②左右两家的牌还在屏幕左右头像旁——旧槽 `left:4px/right:4px` 相对整张牌桌边缘，不是徽章两侧；③打出去牌上的「级/百搭」角标 7px 太大。
- **改动**（HCX `muse-games/public/`）：新增独立锚点层 `.table-anchor`，`position:absolute` 挂在整个 `#view-table`（`position:relative`, `height:100%`）上，`top:46%` 固定，不随任何内容伸缩。四向出牌槽/徽章/待压提示全部移入；左右出牌槽 `.play-left-slot/.play-right-slot` 嵌进 `.level-center` 行内，紧挨徽章左右；桌面 mini 角标 7px→5px（百搭 4.5px）。
- **部署**：版本 `1796296623509 → 1796297545527`；备份 `public/*.bak-anchor-20261203-193306`；jsdom 验锚点归属/出牌槽在徽章内/无重复 ID；重启后 health 200，公网 `table-anchor`/`play-left-slot` 已生效。

#### 掼蛋四向出牌区布局事故修复：CSS 通配覆盖 absolute（19:1x-hotfix）

- **事故**：19:13 部署的四向出牌区用户截图显示「不要」飘到左上、级数徽章与待压提示沉到下半屏，全乱。根因：老规则 `.table-wrap > * { position: relative }` 在 CSS 文件末尾，与新增 `.play-*/.level-center { position: absolute }` 同优先级，后者被反盖成 relative，退回普通流。jsdom 只验 DOM/逻辑，验不了 CSS 层叠，静态全绿但画面错。
- **修复**：把老规则限定到 `.table-wrap > .seats, .table-wrap > .paused-mask`，不再覆盖出牌槽；版本 `1796296337365 → 1796296623509`；备份 `public/*.bak-cssfix-20261203-191740`；重启后 health 200、公网 CSS 已无 `table-wrap > *`。教训已记入 `agent-lessons.md` 第 35 条。

#### 掼蛋四向出牌区：左右横排 + 级牌角标 bug 修复（19:1x）

- **改动**（HCX `muse-games/public/`，本机源 `/root/workspace/life/muse-games/`）：①四向出牌区——对家出的牌在级数徽章上方、上家在左、下家在右，左右牌缩到 15px 且 `flex-wrap:nowrap` 横排（此前竖着堆在头像下）；我出的牌/「不要」移到徽章下方我这一侧；待压提示再往下。级数徽章绝对定位钉在桌心，任何一家出牌都不挪。终局摊牌（reveal）保留在各自头像下。②级牌角标 bug：`.m-lvmark` 用 `position:absolute` 但父元素 `.mini` 没有 `position:relative`，角标飞到牌桌角落——补定位基准，角标改金/红小胶囊；打出去的牌上现在能看到「级」/「百搭」。
- **背景**：用户实测反馈「我出的牌和不要在打到几上面不合适」「左右两家的牌要横着排」「打出去的级牌没有特殊显示」。
- **部署**：版本 `1796295017713 → 1796296337365`；部署前房间 finished/paused；备份 `public/*.bak-fourway-20261203-191314`；jsdom 验证四向槽归属/角标/摊牌位置/无重复 ID 全通过；scp 后重启，本地与公网 health 200，新 DOM 标记上线。

#### 掼蛋级数钉桌心 + 级牌角标（18:5x）

- **改动**（HCX `muse-games/public/`，本机源 `/root/workspace/life/muse-games/`）：①各方打到几的徽章改为「桌面正中固定簇」——我出的牌在上、级数居中、待压提示在下，出牌槽 34px/提示槽 20px 固定高度，有无牌都不挪动徽章；数字 15→21px（小屏 17–18px）。②级牌特殊标志：普通级牌金底金边+右上角小「级」，红桃级牌（万能牌）红金渐变+光晕+「百搭」；**打出的 mini 牌同步标记**（此前完全没有级牌标识）。
- **背景**：用户反馈级数仍偏下（实机截图 y≈1930 远离桌心），且要求红桃级牌做特殊标志。
- **部署**：版本 `1796293993651 → 1796295017713`；部署前 `suspended_rooms` 为 finished/paused 无进行中牌局；备份 `public/*.bak-levelmark-20261203-185218`；jsdom 验证角标/固定簇/无重复 ID 全通过；scp 后重启，本地与公网 health 200、版本号已生效。
- **备份**：本机 `public/*.bak-levelmark-20261203-184655`。

#### 掼蛋牌桌界面升级：级数居中 + 出牌上浮 + 进贡方位对齐（18:3x）

- **改了什么**（HCX `muse-games/public/`，本机源 `/root/workspace/life/muse-games/` 同步）：B 方案——双方级数徽章从牌桌顶排两角移到桌面正中左右并排（我方左/对方右，金色 `act` 高亮保持不变）；我的出牌从底部头像条上移到桌面中央上方，与其他三家「牌列在自己面前」一致，头像条留底部只显身份与张数；顺带删掉 `index.html` 里重复的第二个 `#last-play`（同 ID 两个只绑第一个）。进贡/还贡提示条与结算浮层的「东/南/西/北」改为桌面视角的「我/下家/对家/上家」，解决提示里说「西进给东」但桌上找不到对应方位的尴尬。
- **为什么**：用户反馈级数位置太偏、自己的出牌沉底不合理；并用「季/方位不一致」的实际体验问题要求顺手修。
- **部署**：`tools/bump-assets.sh` 升版本号 `1796292821827 → 1796293993651`；部署前查 `suspended_rooms` 两条（`room_1`=finished、`room_2`=paused，无进行中牌局）才重启，避免丢步；本地 7103 隔离实例 + jsdom DOM 验证（我的牌进新容器、底部无牌、级数高亮正确、进贡文案正确、无重复 ID）后 scp 到 HCX，`systemctl restart muse-games`，本地与公网 health 200、版本号与新 DOM 标记均已生效。
- **备份**：本机 `public/*.bak-layout-20261203-183117`，HCX `public/*.bak-layout-20261203-183813`。

### 2026年12月2日

#### 掼蛋平台：手动接管后 10 秒静默重进托管（14:30 上线）

- **需求**：托管被手动操作打断后，10 秒无动静重新进入托管（防挂机/掉线卡桌）。
- **实现**（commit `e929343`）：`turnTouch` 取消托管后启动 `_turnIdleTimer`（10 秒），守卫通过则 `scheduleAITurn` 重新托管；每次操作重置窗口，出牌/过牌取消窗口；封盘/恢复/构造补齐定时器清理。前端零改动——新 `turn_timer` 下发后倒计时自动重现。
- **实测**：点牌取消 → 静默 11 秒 → 重新托管 → 自动出牌与建议一致（6 张全同 id）✅。
- **踩坑**：proot 里残留 4 个旧测试服务全绑 7102，新连接一直打到旧代码；`ss/lsof/fuser` 不可用，扫 `/proc/*/environ` 找 `PORT=7102` 的 node 进程、按启动时间留新杀旧。
- **备份**：`*.bak-idle-1202`（ws/lobby/suspend）；技术文档 §7.11.19 同步。

#### 掼蛋平台：托管三修复——点牌即停/建议锁定一致/轮次清选中（13:18 上线）

- **用户反馈**：① 手动点牌后倒计时还在走；② 自动选中的牌与实际出的有时不一样；③ 模拟选中的牌跨轮残留。
- **修复**（commit `e9bb590`）：新增 `select_cards` 消息（点牌即上报，服务端 `turnTouch` 清定时器回 `turn_cancel`）；15 秒锁定建议（`turnLocked` + `_turnLockTimer`），20 秒用锁定的那手 id 出牌、不再重新 decide；`renderTable` 以 `roundNo:history.length` 为轮次签名推进即清选中。
- **实测**：建议与实际出牌 6 张全同 id ✅；点牌后超期无 `auto_played` ✅。测试坑：比对时必须按 `lastPlay.seat===0` 过滤真人自己的那手，否则会拿 AI 跟牌误判为不一致。
- **备份**：`*.bak-turnfix-1202`；技术文档 §7.11.18 同步。

#### 掼蛋平台：计时条回退胶囊版、改 18px 细条（13:05 上线）

- **用户否决胶囊试验**：进度条和出牌按钮同行「不符合常理」，出牌按钮不稳定。
- **回退并定稿**（commit `0971402`）：恢复独立占位条并压细——28px→18px、数字 16→12px、进度条 120→110px；固定占位 + visibility 机制不变，零抖动。技术文档 §7.11.17 更新试验结论。

#### 掼蛋平台：计时条改按钮行内胶囊（试验版，12:45 上线）

- **背景**：用户要比较「计时条藏进按钮行」的效果。
- **改动**（commit `59f89af`）：计时条从独占 28px 一行改为 actions-row 左侧紧凑胶囊，宽 0 隐藏、`.on` 展开带过渡，行高不变不抖；省出高度还给牌局。备份 `*.bak-cdpill-1202`；技术文档 §7.11.17。

#### 掼蛋平台：计时条固定占位杜绝整桌抖动（12:25 上线）

- **背景**：计时条只在真人回合出现（有时有有时没有属设计使然），但出现/消失会推高整桌，屏幕抖动。
- **修复**（commit `8114451`）：计时条高度恒定 28px，隐藏改用 `visibility:hidden` 占位、显示切 `.on` 类，不改 `display`——布局零位移。资源版本号 bump。
- **验证**：生产重启健康 200，公网 CSS/JS 含新标记；备份 `*.bak-cdfix-1202`；技术文档 §7.11.16 同步。

#### 掼蛋平台：级数拆两角徽章 + 倒计时挪回自己区域（12:10 上线）

- **背景**：用户反馈 ① 级数横条占一整行浪费垂直空间；② 倒计时在牌桌顶部，与自己相关性显得隔离。
- **改动**（commit `c2a50a2`）：级数条拆成两枚徽章嵌牌桌顶排两角（左我方/右对方，与对家平齐），网格三行改两行省出垂直空间；倒计时挪回 self-area 手牌正上方；徽章渲染带签名检查；顶栏只留局数。资源版本号 bump。
- **验证**：生产重启健康 200，公网 `app.js`/`table.css` 均含新标记；备份 `*.bak-lvbadge-1202`；技术文档 §7.11.15 同步。

#### 掼蛋平台：牌桌布局重排（头像沉底）+ 闪烁治理（11:50 上线）

- **背景**：用户反馈打牌过程中老是闪烁——头像/信息在手牌上方，手牌、座位、计时条每次广播都整块重写 innerHTML，DOM 重建导致视觉跳动。
- **布局重排**（用户口径）：自上而下改为 计时条（牌桌顶部横跨）→ 对手座位 → 中央出牌区 → 手牌 → 出牌按钮 → 我的头像/信息（沉底横条）。`#self-seat` 移出网格进 `.self-area` 末尾，网格加 `cd` 行。
- **闪烁治理**：`renderSeats`/`renderSelfSeat`/`renderLastPlay`/`renderTribute` 加 `dataset.sig` 内容签名，没变不写 innerHTML；倒计时条改静态骨架只更新数字与进度宽度；进贡倒计时拆独立节点。
- **上线**（commit `123109e`）：生产重启健康 200，公网已下发新代码（sig 检查 10 处、`grid-area: cd` 1 处）；备份 `*.bak-layout-1202`；技术文档 §7.11.14 同步。

#### 掼蛋平台：真人回合 20 秒托管出牌 + 倒计时（10:37 上线）

- **背景**：真人出牌回合原本没有任何超时机制（AI 与进贡有，真人没有），不出牌就永久卡桌。
- **规则**：回合开始服务端按 5 档算建议并下发 20 秒 deadline；前端显示倒计时（≤5 秒变红）；**15 秒模拟人工选中**建议牌（浮起，可反悔）；**20 秒**服务端自动出牌/过牌。玩家任意时刻手动出牌则取消托管。
- **实现**（commit `6510d9b`）：`platform/ws.js` 新增 `scheduleAITurn`/`cancelTurnTimer`，`scheduleAI` 按座位分流；`lobby.js` 下发 `turnDeadline`/`turnSuggestion`（建议只对本人可见）、封盘清托管；`suspend.js` 恢复时清状态；前端 `app.js` 加 `onTurnTimer`/`renderTurnCountdown`/`simulateSelectSuggestion`，`index.html`+`table.css` 加倒计时条。
- **验证**：隔离实例实测 —— 20 秒自动出牌 OK（`turn_timer` → `auto_played`+`action_done`），手动出牌取消托管 OK（再等 21 秒无 `auto_played`）；生产重启健康 200，公网 `app.js`/`table.css`/`index.html` 均 200 且含新代码。
- **踩坑一**：首次冒烟测试 `turn_timer` 未收到，误判为 `userSockets` 键类型问题；实为测试脚本在残留数据的旧库上建房、取到旧房间。冒烟必须用干净 DB。
- **踩坑二**：`app.js` 更新后公网仍返回旧内容，因 `index.html` 的 `?v=` 版本号未变、中间缓存按 URL 缓存。已 bump 全部资源版本号（`1796179000894`）。
- **备份**：生产 `*.bak-timer-1202` 六份（ws/lobby/suspend/app/index/table）。

#### 掼蛋平台：牌面精致化 + 大小王用酱酒徽标 + 修复水印不显示（03:15 上线）

- **背景**：用户反馈三点——手牌「粗犷」不美观、手牌与别人出牌视觉不一致、桌面 logo 没显示。
- **改动**（commit `c311f72`）：
  - 数字牌改白牌细金边、中央淡酱酒徽标、底部单一干净牌角（去掉早期双牌角杂乱）；叠列露出比例 .55。
  - 大小王用知识库圆形徽标做牌面：大王彩色金框、小王灰度银框；裁出 `joker-emblem.png`（128×128）。
  - 出牌 `miniCard()` 同步精致白牌 + 大小王徽标，与手牌一致。
  - 水印从 `.center::before` 移到 `.table-wrap::before`——原被 `.center` 的 `overflow:hidden` 裁掉所以不显示，透明度 .10→.22。
- **验证**：手机 Edge 预览逐版看效果（含用户两次反馈：大小王配色、牌角简化）；生产重启健康 200，两 logo 资源外网 200，新 CSS/JS 已下发。
- **备份**：`app.js.bak-cardfinal-1202` / `table.css.bak-cardfinal-1202`；技术文档 §7.11.11/§7.11.12 已同步。

#### 掼蛋平台：牌桌加贵州酱酒 logo 淡水印（02:13 上线）

- **来源**：用户要在牌桌加入贵州酱酒元素，logo 找到于 HCX 知识库 `~/work/jiangjiu/meetings/20261023/assets/`（彩色横幅 3199×728 + 白色徽标 1257×678，均透明底）。
- **改动**：两版 logo 复制到 `public/assets/`；`table.css` 的 `.center::before` 用彩色横幅做中央水印，opacity .10、灰度微暖、`pointer-events:none`、`z-index:0`，不挡出牌与「待压」提示。白色版留作备用。
- **验证**：生产重启健康 200，logo 内外网静态资源均 200，CSS 已下发。
- **上线**：commit `11495f9`，生产备份 `table.css.bak-logo-1202`；技术文档 §7.11.12 同步。

#### 掼蛋平台：手牌改同点数叠列、底边对齐向上生长（01:50 上线）

- **背景**：用户参考其他游戏截图，觉得手牌应按点数分组叠放更好读。
- **改动**：`app.js` 新增 `groupHand()` 按牌力档分组（王>级牌>A>K…>2），同档竖叠一列、由大到小横排；`cardHTML` 改为牌角点数+花色 + 牌心大花色。**方向经用户纠正**——第一版顶对齐向下挂，改为底边对齐、`column-reverse` 向上长（抬牌往上浮才不压别家）；级牌金框、选中置顶金边。
- **验证**：手机 Edge 打开内联真实 CSS 的预览页（`tools/build_hand_preview.mjs` 产出）逐版看效果；生产重启健康 200，外网 200，HTTP 已下发新资源（`groupHand` / `hgroup` 命中）。
- **上线**：commit `3fbf406`，生产备份 `app.js.bak-cardlayout-1202` / `table.css.bak-cardlayout-1202`；技术文档 §7.11.11 同步。

#### 掼蛋平台：房间记忆按账号隔离 + waiting 允许选座（01:02 上线）

- **现象**：新朋友注册进房后①觉得「恢复牌局没分房间」，②选不了位置、被默认塞到房主下家且点选座无反应。
- **根因**：①串房在客户端——`sessionStorage.muse_room` 不认账号，同标签页换人登录后自动 `join_room` 进上个账号的房间（服务端按房间隔离本来是对的）；②`join_room` 的「已在座回座」分支无条件忽略 `msg.seat`。
- **改动**：前端房间记忆改 `muse_room_<userId>`、旧裸键丢弃、登录/退出清状态（`app.js` / `email-ui.js`）；服务端仅 `waiting` 时按 `msg.seat` 走 `room.sit()` 换座，其余状态明确拒绝（`ws.js`）。commit `e142d8c`。
- **验证**：隔离实例 7101 三账号实测——默认下手(1)→选座到 2 位成功、陌生人恢复封盘房被拒；前端账号隔离纯函数测试通过；生产重启健康 200、`恢复封盘房间 2 个，失败 0 个`。
- **备份**：HCX `*.bak-roomfix-1202`（三份，保留）。技术文档 §6.8/§11.43/§12.42 已同步。

### 2026年12月1日

#### 掼蛋 AI P0：记牌 + 粒子滤波信念（17:0x~17:5x，上线）

- **目标**：依据 HCX 调研报告 §1（guandan-rl 把「预测另外三家手牌」当辅助任务，+0.4 级/局），用单机 Node、无 GPU 的粒子滤波信念替换 MCTS 的均匀世界采样，把 tier5 vs tier3 从 67.5% 提到 ≥72%。
- **新建** `games/guandan/belief.js`（每家 200 粒子、硬约束+软似然、权重衰减 ×0.3 不硬删、超时/耗尽降级中性 0.5）与 `tools/belief_bench.mjs`（预测准确率 vs 多数类基线，真值用真实手牌 + canBeat）。`ai.js` / `ai_mcts.js` 改动，备份 `*.bak-belief` 保留。
- **三个接法的实测账本**（唯一变量=信念，tier4 设为纯均匀 MCTS 作对照）：
  - 全程信念采样 → tier5 vs tier3 **45.0%**（严重负收益）。开局无观测，信念≈均匀但有偏，替换掉 MCTS 无偏采样，搜索稳定收敛到错误结论。
  - 前置否决 MCTS（71% 准确率单点判断覆盖 25 世界平均）→ 无效，对打数字与基线逐位相同。
  - **残局信念采样（手牌 ≤14 才切换，全程积累观测）→ tier5 vs tier3 70.0%（40 局与 80 局一致）**，比基线 +2.5 点，但未达 72% 目标。tier3 vs tier4 57.5% 与基线逐位一致，证明对照有效。
- **信念模块自身达标**：预测准确率 68.2%（多数类基线 54.0%）、多数类 +14.2 点、单步 update 0.058ms（目标 <5ms）、err=0；中段第 25 步采样对真实手牌命中率 27.2% vs 随机 13.7%；世界合法性 200/200。
- **既有缺陷（非本次引入）**：tier4/5 的差异参数（noise/bombFloor/thrift/tieEps）全在启发式打分里，而 MCTS 分支直接 return，导致两者在 MCTS 路径下是同一个 AI。本次把「是否启用信念」设为两者唯一区分点，使强度差异可干净归因。
- **上线**：`muse-games.service` 重启部署残局接法（PID 936421，health 200，tier5 实跑整局 91 步、信念为 4 家创建、无错误日志）。未达 72% 是结论，不调权重刷分。
- **部署暴露的既有隐患（已修）**：`ai_mcts.js` 一直 `import ./value_net.js`，但该文件**从未入库**，之前线上进程没重启过、一直跑内存里的旧代码，所以没暴露；本次重启后服务立刻 `status=1/FAILURE` 进入重启循环。补传并提交 `value_net.js`（commit `39afa20`）后恢复。教训：**长期不重启的服务，磁盘代码与运行代码会漂移，重启才是真正的部署验证**。本轮两个提交：`d85f586`（信念）+ `39afa20`（补依赖）。

#### 掼蛋平台上线：残局求解 + 默认 4 档 + 账户菜单分页（14:0x~14:3x）

**上线内容**：`muse-games.service`（HCX，端口 7001）两次重启部署。
14:06 上残局求解版（PID 822114）、14:19 上默认 4 档版（PID 827699），
`/api/health` 200、无错误日志，端到端实跑 tier5 整局 98 步、残局命中 4 次。

**改动**：
- `platform/lobby.js` / `platform/suspend.js`：默认 `aiTier` 2 → 4（含 clamp 与恢复兜底）。
- `public/*`：AI 档次选择从大厅移入「账户」菜单；账户菜单拆成
  资料（只读名片）/ 设置（所有可编辑项）/ 安全（密码、设备、注销）三页。
- 资源版本号刷新，客户端刷新即生效。

**踩到的坑**：残局求解只在 tier≥4 生效，而生产默认档位是 2——
14:06 那次重启虽然上了新代码，**残局求解一次都没跑过**，成了死代码。
直到 14:19 把默认档位调到 4 才真正生效。教训：上线策略改动要同时核对
「默认配置是否让新代码路径可达」，代码上线 ≠ 功能生效。

**归档**：`muse-games/docs/guandan-ai-v2.md` 追加「生产上线与前端改造」一节。

---

