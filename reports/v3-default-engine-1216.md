# v3 潜渊切为默认引擎（2026-12-16）

## 一、决策依据

强度链补齐后（v3 vs v1 **92.3%**、v3 vs v2 **90.5%**，各 400 对 tier5），
用户 2026-12-16 拍板：**把 v3 潜渊设为默认引擎**。

- v3 对两个对手胜率一致 ~91%，非单一对手过拟合
- 生产 7001（muse-games）与 7101（gd-decide）同在 HCX，无跨机网络依赖
- 兜底链完整：`gd-decide.service` Restart=always + 开机自启；v3 worker 6s 超时；
  `sanitizeMove` identify+canBeat 双校验；非法引擎 id 回退 v1
- 重启前生产进行中房间 = 0（重启红线满足）

## 二、改动

| 位置 | 改动 |
|---|---|
| `games/guandan/engines/index.js` | `DEFAULT_ENGINE = v3.id`（原 v1）；注册表仍三引擎并列 |
| `games/guandan/L0_CONTRACT.json` | index.js 契约哈希同步 `e1203cc7…`（P-2 受保护文件） |
| `platform/lobby.js` | `Room` 构造 `aiEngine` 默认 `'v3'`；`sanitizeEngineId` 非法回退仍 v1（安全兜底不变） |
| `public/app.js` | 新用户默认 `aiEngine='v3'`（老用户 localStorage 显式选择**保持**，不覆盖）；引擎选项文案更新 |
| `games/guandan/engines/v3.js` | `worker.unref?.()`——lazy worker 不挂住进程退出（测试/短命脚本不再 6s 超时挂起）；生产 server 有其他句柄保活，不受影响 |
| 测试 | `v3.test.js` 断言默认引擎 v3 + 新增 DEFAULT_ENGINE 断言；`p0fixes.test.js`/`publicstate-userid.test.js` 显式 `aiEngine:'v1'` 隔离引擎依赖（这些用例测平台权限/生命周期，非引擎） |
| `public/index.html` | 资源版本 bump → `1797420187125` |

**设计边界**：只改「默认选择」，不改「安全兜底」——`sanitizeEngineId` 非法回退、
`ws.js` 的 `room.engine || 'v1'` 决策兜底、`MuseEngines.set` 非法回退均保持 v1，
兼容老客户端与脏值场景。

## 三、验证

- 门禁：`npm test` **274/274**、契约 **14/14**、L0 **16/16**、账本自洽（45 条 / 权威 40 flag）
- 部署：提交 `b941e5d` → HCX `deploy.sh` → 手动重启（见下）→ **23/23 通过**
- 线上：`engineDefault:"v3"`、`engines:["v1","v2","v3"]`、进程 `startedAt=2026-12-16T11:24:43Z`
  晚于提交；前端 `v=1797420187125`（线上=磁盘）
- 端到端：`node tools/v3_e2e_check.mjs` 经 SSH 隧道（`-L 17101:127.0.0.1:7101`）**6/6 通过**
- 7101 决策服务健康：`{"ok":true,"model":"guandan-medium.pt"}`

## 四、踩坑：deploy.sh 重启被跳过

第一次 `deploy.sh` 得到 22/23，唯一 FAIL 是「服务已重启」——根因是**我调用 deploy.sh 前
手动执行了 `git merge --ff-only origin/main`**，导致 deploy 内 `LOCAL==REMOTE` 判定
「已是最新，跳过 pull/重启」，只跑了 health（旧进程 `engineDefault:"v1"`）。
正解：**直接 `bash deploy.sh`**，让它自己完成 fetch→merge→restart，不要预先 merge。
手动 `systemctl restart muse-games` 后 23/23 全过。

另：v3 e2e 若本机 SSH 隧道未建（127.0.0.1:17101 不通），会误报 5/6
（「无牌可压应 pass」假阴性）——先确认隧道 `curl 127.0.0.1:17101/health` 再判定。

## 五、已知特性 / 遗留

- **吞吐**：v3 全局单 worker + `Atomics.wait` 同步阻塞，多房间决策串行化；
  生产 6 房间规模实测正常（单决策 ~32ms，远低于 6s 超时）。高并发场景需另评估。
- 老用户 localStorage 已存 `aiEngine='v1'/'v2'` 的**保持原选择**，默认切换只影响新用户/无存储。
- tier3/4 未验证（RL 不吃档位，优先级低）。
