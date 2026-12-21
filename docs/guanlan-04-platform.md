# 掼蛋 AI 工程 · 04 平台运维手册

> 定位：L2 平台层的**运维手册**。回答「怎么部署、怎么双端同 hash、集群怎么跑、测试怎么隔离」。
> 操作细节见 `L1-HANDOFF.md`（施工交接卡）。

## 一、运行环境

- **开发**：本机 proot（Ubuntu 24.04，Android 手机内），工作目录 `/root/workspace/MUSE/guandan/muse-games`
- **生产**：恒创云 HCX，`/data/work/muse-games`（main 分支纯 git checkout；2026-12-21 起，旧 `~/Codebase/muse-games` 已随系统崩溃消失）
- **测试**：HCX `/data/work/muse-games-test`（独立 git clone + 独立 db + 独立 node_modules，2026-12-21 重建）
- **三点 Git 一致性（2026-12-21 起，用户拍板）**：本地开发库（权威）→ GitHub `heart5/muse-games`（枢纽+备份）→ HCX 双 git clone。升级统一 `git fetch && git reset --hard origin/main`，**禁止 scp/rsync/tar 直传**。
- **muse.db 每日备份**（2026-12-21 起）：HCX cron `0 4 * * *` → `/data/sbase/muse_db_backup.sh`（VACUUM INTO，保留 21 份 → `/data/backups/muse/`）。教训：12-21 凌晨系统三连重启，data/ 重建为空库且无备份，全部账号/对局丢失。
- 服务：`muse-games.service`（:7001 生产）/ `muse-games-test.service`（:7002 隔离测试）
- 无 `GD_*` 环境变量（除采集开关 `GD_CAPTURE_STYLE=1` drop-in）

## 二、双端同 hash（2026-12-21 起废弃）

**现行方式：全部走 GitHub。** 本地 `git push origin main`；HCX 生产/测试各自 `git fetch && git reset --hard origin/main`。
三点天然同 hash（同一 origin），无需任何特殊提交技巧。

<details>
<summary>旧 R0 做法（tar 同步 + commit-tree 成对提交，已废弃，留档）</summary>

两端 git 无 remote，通过 tar 同步文件 + `commit-tree` 固定元数据成对提交：

```bash
# 同步文件
git ls-files -z | tar --null -czf - -T - | ssh ... 'cd <prod> && tar xzf -'

# 两端各执行（TREE/BASE/日期/说明逐字相同）
TREE=$(git write-tree); BASE=<parent>
export GIT_AUTHOR_NAME='L0-canonical' GIT_AUTHOR_EMAIL='l0@canonical.local'
export GIT_COMMITTER_NAME='L0-canonical' GIT_COMMITTER_EMAIL='l0@canonical.local'
export GIT_AUTHOR_DATE='...' GIT_COMMITTER_DATE='...'
git commit-tree "$TREE" -p "$BASE" -F msg.txt
git update-ref refs/heads/dev <hash>      # prod 用 refs/heads/main
```

**踩过的坑**（都真实发生过）：
- `-m` 对 `-F`：`-m` 额外补换行 → hash 不同。统一用 `-F`。
- `git log --format=%B` 导出说明会多一个换行 → hash 不同。用原始 msg 文件。
- 日期用未来时间 → 进程启动时间早于提交，造成假象。用真实已过去的时间。
- 远端 parent 对象不存在 → commit-tree 失败。确认 base 对象在远端存在。

</details>

## 三、部署与生效

```bash
# 1. 确认未完成对局 = 0
# 2. git fetch && git reset --hard origin/main（生产与测试各自做）
# 3. 依赖有变时装依赖（HCX 需 export PATH=/data/sbase/opt/node24/bin:$PATH）
# 4. 重启服务
ssh hcxbaiyefeng 'sudo systemctl restart muse-games.service'
# 5. 核对（缺一不可）
ssh hcxbaiyefeng 'ps -eo pid,lstart,args | grep platform/server.js'   # 启动时间 > 提交时间
curl localhost:7001/api/health                              # {"ok":true}
curl localhost:7002/api/health
```

**铁律**：磁盘 hash 对了不代表内存是新代码。必须核对**进程启动时间晚于提交时间**。
（L1 曾出事故：报告写「prod 全绿」但服务没重启，进程内存仍是旧代码。）

### 近期生产部署历史（2026-12-15～16，四批，均 23/23 端到端验证通过）

| 批次 | HEAD | 内容 | 验证 |
|---|---|---|---|
| 1 | `a5d5f6c` | 首轮全层修复（L0 牌型 / L1 信念 / L2 权限 / L3 注入 / 治理收尾） | 23/23 端到端，HEAD/进程时间核对无误 |
| 2 | `ecbda81` | A/B/C 类治理收尾（安全纵深 + 工具链 + endgame 花色修复） | 23/23 端到端 |
| 3 | `3695de1` | MCTS 两 P1 带 flag 修复 + 性格参数上移方案 A（默认逐字节等价，棋力不变） | 23/23 端到端，见 `reports/mcts-planA-closeout-1216.md` |
| 4 | `d955c02` → `dd58fcc` → `2de4d10` | v3 阶段2：`set_view` 5 参数（HCX 侧）+ 服务端透传 + v3.js 历史 payload（`GD_V3_HISTORY` 默认开） | 23/23 端到端，见 `reports/v3-stage2-history-1216.md` / `v3-stage2-ab-result-1216.md` |

> 当前 HEAD / 前端 `?v=` 的**现状快照以 `INDEX.md` 为单一来源**，本表只记历史批次、不复述当前值。

## 四、分工：dev 跑计算，prod 只落地核对

| 环境 | 跑什么 |
|---|---|
| dev | 契约/模块/确定性/style_axes/platform/baseline 全跑 |
| prod | HEAD、env、进程启动时间、health、asset 版本号——**不跑 baseline / determinism** |

（prod HCX 上 `check_determinism.mjs` 超时 exit 124，计算类门禁确属 dev。）

## 五、集群跑分

调度器为公用件 `/root/workspace/dsh-cluster/bin/cluster.mjs`（2026-12-08 切换，
从本项目 `tools/cluster.mjs` 迁出；240 局 v1/v2 双验证逐位一致，快约 15%）。链路：

`dsh-cluster/bin/cluster.mjs` → SSH fanout（按 `config/nodes.json` 权重切段）→
`tools/worker.mjs` → `arena_core.mjs` → `runRange` → 汇总。

节点清单在 `dsh-cluster/config/nodes.json`（当前：本机 proot / Pixel6Pro / WSL(i7) /
恒创云HCX / P50Pro / 腾讯云TC）。LAN/跳板、自机检测、env 透传均由该配置声明。
- 不在同一 WiFi 时须 `DSH_CLUSTER_LAN=0`（Pixel6Pro LAN 直连不通，走跳板）。
- HCX 自托管用 hostname 检查跳过（否则本地与远端写同一目录 `~/dshcluster/<hash>` 冲突，
  40 局跑出 52.5% 错误结果，加 hostname skip 后恢复 47.5%）。
- 节点掉线不补局，门禁看 JSON 的 `games` 字段是否等于请求局数。
- 集群 400 对 A/B 约 1 分钟、本机要几十分钟；跑前先 `--probe` 探活，结果 `games` 缺局即重跑，不拿残缺数据判定。
- **baseline 断言口径（2026-12-15 修正）**：`tools/baseline.mjs` 对 **<120 局只冒烟、不断言胜率**；
  **≥120 局**才按权威值 45.7%±5 做 ±5 断言。旧「40 局必断言」口径作废（详见 `reports/b-class-closeout-1215.md` §二）。
- `dsh-cluster` 源头 `config/tasks.json` 已清 4 个 retired flag、补 `GD_MCTS_LEAD_TOPK`；生成物 `dsh.cluster.json` 已同步。
- 旧 `tools/cluster.mjs` 保留作回退（已标 deprecated），归档文档历史引用不改。

## 六、测试隔离（强制）

- 7002 = 隔离实例，独立 DB `data/muse-test.db`，JWT 在 `/etc/muse-games-test.env`（chmod 600）。
- 打 7002 可以，**不要打 7001 生产实例**做验证。
- 7002 的进程可能比 7001 旧（如 L1-4 时 7002 仍是 21:26 旧进程），验证新行为前先重启。
- 不要往 prod 仓库目录放临时文件，探针一律走 `/tmp`（L1-3 踩过残留坑）。
- SSH 间歇 `Connection refused` 时用带退避的重试脚本。

## 七、前端资源版本号（红线）

改了 `public/` 下的 js/css **必须**先执行 `tools/bump-assets.sh` 升级 `?v=` 版本号，否则手机端
24 小时长缓存导致「部署了但效果没出来」。当前 `?v=` 值**以 `INDEX.md` 为单一来源**（部署核对时读该口径，本文不复述当前值）；实现位置在 `public/index.html`。

> **2026-12-15 实测再踩**：积分亮分部署（`7647ed5`）漏跑 bump，用户「恢复牌局打完不出分」——
> 计分其实已落库（rankings 已更新），是浏览器仍跑旧 app.js 的结算浮层。根因是 `deploy.sh`
> 只 git 同步 + 重启、不 bump 版本号，而 `verify_deploy` 只验「线上=磁盘」，磁盘上 `?v=` 本身
> 就是旧的，查不出来。**教训：改 public/ 后 bump 必须是部署动作的一部分，不能靠 verify 兜底。**
> 版本演进：`1797144650995`（12-13）→ `1797314526189`（12-15 积分亮分补 bump）→
> `1797314774346`（12-15 引擎徽章）→ `1797315136943`（12-15 头像网格修复）。

管理后台被 Apache WAF 拦 PATCH 的坑已通过开发模式处理。

## 七点五、v3 决策服务（HCX `gd-decide.service`）

v3 潜渊不跑在本仓库进程里，而是 HTTP 调 HCX 上常驻的 guandan-rl 决策服务：

- 代码两处同源：本仓库 `tools/gd_decide_server.py` 与 HCX `~/guandan-rl/gd_decide_server.py`，改动要**两边同步**（`scp` + 重启）。
- 托管：systemd 用户服务 `gd-decide.service`（`Restart=always`、`RestartSec=3`、`enabled`），
  `ExecStart=/etc/miniconda3/envs/lsp/bin/python ~/guandan-rl/gd_decide_server.py`，
  `Environment=GD_DECIDE_PORT=7101`（`GD_DECIDE_HOST` 默认 127.0.0.1，多机放行时设 0.0.0.0）。
  日志 `journalctl --user -u gd-decide`。健康检查 `curl localhost:7101/health` → `{"ok":true,...}`。
- 连接配置走 env：`GD_DECIDE_HOST`/`GD_DECIDE_PORT`/`GD_DECIDE_URL`（muse-games 侧）；
  生产机 7101 只对 ufw 白名单 IP 放行，本机 proot（IPv6 出口）与 HCX 自身公网都不通 →
  本地验证用 SSH 隧道 `ssh -f -N -L 17101:127.0.0.1:7101 hcxbaiyefeng` 再设 `GD_DECIDE_HOST=127.0.0.1 GD_DECIDE_PORT=17101`。
  集群 A/B 则 `GD_DECIDE_HOST=149.30.242.156` + `--nodes WSL,TC,Win`。
- **改 HCX 侧 Rust（`~/guandan-rl/src/py.rs`）后**：`maturin build --release` → `pip install --no-deps --force-reinstall`
  → `systemctl --user restart gd-decide.service`。fork 只有 `src/py.rs.bak-s1` 备份，**无 git 分支**。
- 端到端门禁：`node tools/v3_e2e_check.mjs`（6 用例，连真实决策服务）。

## 八、验证工具箱

```bash
node tools/check_platform_style.mjs --e2e --games 1   # 真实对局 E2E（临时 DB + 空闲端口）
node tools/check_deploy_safety.mjs                    # 生产 JWT secret 启动校验兜底（静态门禁）
L13_STYLE_TIMEOUT=1 ...                               # 覆盖托管开关开路径
```
E2E 支撑脚本 `tools/_platform_e2e.mjs` 支持 `--port` 打外部实例（如 prod 7002）。

> **JWT secret 安全**：`platform/auth.js` 的 `assertProdSecret()` 在 `NODE_ENV=production` 时
> 强制要求显式设置且长度 ≥32 的 `JWT_SECRET`（默认值/缺失即 `process.exit(1)`），
> `platform/server.js` 启动即调用。dev/test 不触发。`check_deploy_safety.mjs` 静态确认
> 这条兜底链存在，防止后续改动把它删掉。部署时 secret 由 systemd unit 的
> `Environment=JWT_SECRET=` 提供（deploy.sh 用 `openssl rand -hex 32` 生成）。
