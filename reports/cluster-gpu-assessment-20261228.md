# 集群能力增强后的子代理分配与算力评估（2026-12-28）

> 只读探查与容量评估，未修改任何配置/服务/生产代码，未发 `/decide` 请求，未跑正式 400 对 A/B。
> 探测时间：2026-12-28 13:47~14:0x CST（Asia/Shanghai）。权威依据：`/root/workspace/dsh-cluster/config/nodes.json`、`/root/workspace/dsh-cluster/runs/events.jsonl`、`/root/ops/docs/asus-gpu-plan.md` §六、`/root/ops/docs/dsh-cluster.md` §二十一、`/root/ops/docs/system-changelog.md` 12-28 条目、`reports/engine-ab-v3-vs-v2-20261226.md`、`reports/engine-ab-template-usage.md` §2、`docs/cluster-usage.jsonl`。

## 1. 集群健康与容量（probe 只读确认）

已先核对 `bin/cluster.mjs`：`PROBE_ONLY` 在 `main()` 第 1449 行早退进入 `probe()`（仅执行 `nproc`/`cat /proc/loadavg`/JS 2e7 循环基准），**不建锁、不建任务记录、不推 bundle、不写状态文件**；随后执行 `DSH_CLUSTER_LAN=0 node /root/workspace/dsh-cluster/bin/cluster.mjs --root /root/workspace/MUSE/guandan/muse-games --probe`（13:48 CST，EXIT=0）：

| 节点 | 核数 | 负载 | 基准(ms) | 配置 w | 实测 w | 状态 | 7101 可达性（13:5x 实测） |
|---|---:|---:|---:|---:|---:|---|---|
| 本机proot | 8 | 0.00 | 292 | 0.25 | 0.79 | 在线 ⚠偏差 | 不可达（出口 183.95.249.71，不在白名单） |
| WSL(i7) | 4 | 1.08 | 229 | 1 | 0.67 | 在线 ⚠偏差 | **当前不可达**（出口 119.1.113.239，不在白名单；12-26 曾以 1.204.237.200 可达，出口 IP 已变） |
| Pixel6Pro | 6 | - | 366 | 0.45 | 0.42 | 在线 | 不可达（出口 119.1.190.34，不在白名单） |
| 恒创云HCX | 8 | 1.14 | 1194 | 0.17 | 0.13 | 在线 ⚠偏差 | 可达（hairpin 149.30.242.156，4ms，HTTP 200） |
| 腾讯云Win | 2 | 9.00 | 318 | 0.2 | 0.24 | 在线 | 可达（152.136.222.169，114ms，HTTP 200） |
| 腾讯云TC | 2 | 0.00 | 204 | 0.2 | 0.19 | 在线 | 可达（122.51.102.233，78ms，HTTP 200） |
| P50Pro | 8 | - | 1448 | 0.1 | 0.11 | 在线 | 不可达（出口 119.103.111.44，不在白名单） |
| 华硕WSL | 8 | 0.52 | 153 | 0.75 | 1.00 | 在线 ⚠偏差 | **不可达**（出口 27.17.250.20，不在白名单） |

要点：8/8 在线，无掉线；`华硕WSL` 实测吞吐 w=1.00 为全集群最快单 worker（与 12-28 240 局校准 baselineMs=68 / weight 0.75 一致）。`⚠偏差` 多因当前负载/共享 vCPU 波动：本机 proot 实测 0.79 vs 配置 0.25（292ms vs 校准 183ms）、WSL(i7) 0.67 vs 1.0、HCX 0.13 vs 0.17、华硕 1.00 vs 0.75；配置权重仍以 12-28 08:2x 的 `--calibrate-chunk` 实跑为准，不建议凭单次 probe 改权重。腾讯云 Win 负载 9.00（2 核份额机）偏高，是尾延迟风险点。

## 2. 华硕 GPU 能力边界与调用路径

**服务实况**（13:5x 从主控 `ssh asus-wsl` 探 `http://127.0.0.1:18992/health`）：
`{"ok":true,"cuda":true,"device":"cuda:0","torch":"2.6.0+cu126","name":"NVIDIA GeForce MX150","compute_cap":"6.1","vram_mb":4096,"sm":3}`。
小规模 `POST /bench {"size":256}` → `{"ok":true,"size":1024,"seconds":0.00255,"tflops":0.8427,"device":"cuda:0"}`（服务端 `n=max(64,min(4096,n))`，故 256 被抬到 1024；与 ops 记录的 0.52~0.88 TFLOPS 一致）。WSL1 桥接 10 次 `/health` RTT 中位 **1.99ms**（1.84~2.26ms）。

**上限**：MX150 Pascal sm_61，无 Tensor Core，FP32 理论约 1.3 TFLOPS、实测 0.52~0.88 TFLOPS；4 GB 显存；`D:\gpu-venv` Python 3.13.14 + torch 2.6.0+cu126（CUDA 12.6 是保留 Pascal 的最后分支）。适合 embedding/相似局面检索/小矩阵前向，不适合大模型训练或 diffusion；FP16 无 Tensor Core 不比 FP32 快多少。

**接口**（`D:\gpu\gpu_server.py`，`ThreadingHTTPServer`，无显式并发上限/队列，共用单张 GPU， torch 为线程安全但多请求会串行抢显存与算力；超时由客户端 `~/sbase/asus_gpu.py` 设 120s）：
- `GET /health`：CUDA/GPU 信息（只读）；
- `POST /bench {"size":1024}`：`n×n` FP32 matmul 测 TFLOPS（n 夹在 64~4096，5 次/3 次重复）；
- `POST /similar {"query":[[f...]],"corpus":[[f...]],"topk":5}`：归一化后余弦相似度 top-k；
- `POST /infer {"vectors":...,"weights":...,"bias":...}`：批量线性前向。

**调用路径**：Win10 19045 上 WSL1 无 `/dev/dxg`，NVIDIA CUDA on WSL 仅支持 WSL2，故 WSL1 内不能直连 CUDA；Windows 侧常驻服务绑死 `127.0.0.1:18992`，WSL1 与 Windows 共享 loopback，经 `~/sbase/asus_gpu.py health|bench|similar|infer` 或 `POST http://127.0.0.1:18992/...` 调用。**主控与其他 7 节点均不能直连 18992**（无端口转发/公网隧道）；若共享需另加独立反连 HCX 隧道（不碰 12426）。掼蛋侧纯新增 `tools/gpu_similar.mjs`（`createSimilarBackend()` 优先 GPU、不通回退 CPU；157 局 `replay-1205.json` 33 维原型，GPU/CPU top5 一致、分数最大差 0；首次 GPU 请求 1932ms 含冷启动，157 局量级 CPU 更划算，等扩到几千~几万局面再切）。**集群 JS 对局/训练全吃 CPU，GPU 不进 cluster 调度**（`dsh-cluster.md` §二十一）。

## 3. 400 对 / 800 局 tier5 v3@v2 耗时改善估算

12-26 实测基线（`events.jsonl` `durationMs=8468864` → **8468.9s**，800 局，err=0，hash `37cb5b78126f`）：400 对按 7 节点配置权重 `sum=2.37` 切分，实测分布受当时在线/掉线影响为 WSL 72 / TC 104 / Win 104 / 本机 64 / P50 48 / Pixel 8 / HCX 0（可达 3 节点 272 对；可达节点合计 509/544=93.57%，其余 128 对 v2@v2 50%，总胜率 78.62%）。

按 `lib/split.mjs` `weightedSplit` 对 8 节点当前配置权重（`sum=3.12`）理论切分 400 对：

| 节点 | 12-26 实际对数(7节点) | 新集群理论对数(8节点) | 7101 可达 |
|---|---:|---:|---|
| 本机proot | 64 | 32 | 否 |
| WSL(i7) | 72 | 128 | **否（现网出口变更）** |
| Pixel6Pro | 8 | 58 | 否 |
| 恒创云HCX | 0 | 22 | 是 |
| 腾讯云Win | 104 | 26 | 是 |
| 腾讯云TC | 104 | 26 | 是 |
| P50Pro | 48 | 13 | 否 |
| 华硕WSL | — | 95 | **否** |
| **7101 可达合计** | **272/400 = 68%**（理论 237/400=59.3%） | **74/400 = 18.5%**（若仅加华硕白名单；若补回 WSL 出口 119.1.113.239 → 202/400=50.5%；若把全部 7 个旧节点出口加白 → 305/400=76.25%） | — |

**耗时改善**：华硕是单 worker 最快节点，入池使集群标称权重和由 2.37 → 3.12（+31.6%），理论 wall-time 下界约 `8468.9 × 2.37/3.12 ≈ 6433s`（约 **-24%**，约 1.79h）。但这只是 CPU 吞吐上界：tier5 v3@v2 单局耗时由 v3 的 HTTP 决策与 MCTS 共同决定，7101 不可达节点走熔断快速回退 v2（反而可能更快，但结果为 50% 伪对照），因此**实际耗时随可达白名单变化不可直接套用 24%**。更重要的是可达性风险：

- 华硕 WSL `curl -s http://149.30.242.156:7101/health` 两次均超时（HTTP 000 / TCP_FAIL，出口 `27.17.250.20`），HCX ufw `7101/tcp` 白名单仅 5 条：`1.204.237.227`、`122.51.102.233`、`152.136.222.169`、`1.204.237.200`、`149.30.242.156`（hairpin），**不含华硕出口 IP，也不含 WSL(i7) 当前出口 119.1.113.239**。
- 若不补白名单即开跑，华硕分到的 95 对将退化为 v2@v2 50%，把总胜率从 78.62% 拉低约 `95/400 × 0.5 ≈ 11.9` 个百分点（粗估降至 ~66~68%）；叠加 WSL(i7) 现网出口变更后 128 对也退化，合计 223/400 对（55.75%）为伪对照，总胜率粗估落到 ~58~60%，虽然仍可能过 53%，但已失去真实强度度量意义。**因此华硕入池对 400 对 A/B 的净收益取决于先补 ufw 白名单，不取决于 CPU 吞吐。**

## 4. 子代理/跑分分工建议

1. **并行分析任务下发映射**（只读、无 7101 依赖、互不超发）：
   - `华硕WSL`（最快单 worker、load 0.52、8 核）→ CPU 密集的离线分析/向量化/报告计算、GPU `/similar` 与 `/infer` 批量检索任务（经 `ssh asus-wsl` 调 `~/sbase/asus_gpu.py`）；注意 Windows 与 WSL1 共用 8 核与 8GB 内存，不能同时满跑 4 worker + GPU 大批量。
   - `WSL(i7)` / `腾讯云TC` / `腾讯云Win` → 唯一当前 7101 可达的三台（TC/Win 白名单在册；WSL 需先补当前出口），承担 v3 决策相关的小样本冒烟、归属自检、在线判别；TC 刻意 `procs=1` 保护公网网关枢纽，不要给它压满负载；Win 负载 9.00 先降载再排重任务。
   - `恒创云HCX` → 7101 服务宿主与权威账本/知识库，适合做服务端日志/ufw/一致性核对（本分支已按只读执行）；`本机proot` → 决策/汇总/报告落纸与集群调度（不在 60 网段，必须 `DSH_CLUSTER_LAN=0`）；`Pixel6Pro`/`P50Pro` → 轻量校验（后者 baselineMs=1467，只适合零碎任务）。
2. **避免 7101 不可达退化**：开跑前逐节点 `curl -s --max-time 6 http://149.30.242.156:7101/health`（期望 HTTP 200）+ 核对 HCX `sudo ufw status numbered | grep 7101` 覆盖全部节点当前公网出口 IP（含华硕 `27.17.250.20` 与 WSL(i7) 新出口 `119.1.113.239`、HCX hairpin `149.30.242.156`）；显式传 `GD_DECIDE_HOST=149.30.242.156` 并保证 `GD_V3_HISTORY`/`GD_V3_FUSE`/`GD_FINISH_GUARD` 全节点一致；`v3.js` 熔断器阈值 2 次失败即在不可达节点快速回退 v2，会静默产出 50% 伪对照，因此**开跑前门禁比事后判分更重要**；tier5 必须 `--shard-timeout 1800000`。
3. **记账**：每次集群跑分后按 `docs/cluster-usage.jsonl` 追加一行，字段含 `at`/`purpose`/`cmd`/`games`/`tiers`/`engine`/`nodes_online`/`nodes_offline`/`seconds`/`result`/`codeHash`/`note`（12-26 条目为范例）；GPU 侧另记 `/bench` TFLOPS、`/similar` 规模与耗时，不与对局账本混算。
4. **防 hash 漂移**（`reports/engine-ab-template-usage.md` §2）：`sync.mjs` 用 `bundleHash(ROOT, ['games/guandan','tools'], ['data/bc_model.json'])` 生成远端 `~/dshcluster/<hash>/`。当前本机集群根 hash = **`de1f0b9cd961`**（12-26 正式跑为 `37cb5b78126f`），说明 12-26 后代码已变；开跑前必须确认本机与 HCX `/data/work/muse-games` 的 `games/guandan`、`tools`、`dsh.cluster.json`、`data/bc_model.json` 完全一致，核对 `task.start` 的 `hash` 与本地 `bundleHash` 相同，并抽查节点命令行确为 `engine_ab_template.mjs --engine-a v3 --engine-b v2`（12-26 曾因漏同步出现 41.0%/42.38% 伪结果作废）。收尾核对 `games == expectedGames`、`starts` 覆盖 0..392、`errs == 0`，不足用 `--resume <taskId>` 补缺。

## 5. 风险与缺口（明确列出）

1. **[高] HCX ufw 7101 白名单未纳入华硕**：华硕出口 `27.17.250.20` 不在 5 条白名单内，TCP 探测失败；华硕入池后 95/400 对（理论）将退化为 v2@v2 50%，严重污染 A/B。
2. **[高] WSL(i7) 出口 IP 已漂移**：当前 `119.1.113.239` 不在白名单（12-26 白名单为 `1.204.237.200`），现网 128/400 对（理论）同样会退化；需按当前出口 IP 更新白名单或采用稳定出口方案。
3. **[中] GPU 服务为单机本地桥接单点**：`127.0.0.1:18992` 仅 WSL1 可访问，Win10 不能升 WSL2（Win10 19045 NAT 出口不可修，同 microsoft/WSL#13523），且无跨机共享隧道；Windows 休眠/关机、WSL1 未随 Terminal 独立拉起、GPU 服务进程退出都会导致 GPU 不可用（`createSimilarBackend` 已有 CPU 回退，但只覆盖相似检索）。
4. **[低-中] 自启依赖启动文件夹而非系统服务**：`ASUS-GPU-Service.lnk` → `wscript.exe D:\gpu\gpu_service_hidden.vbs` → `start_gpu_service.ps1`（端口未监听才起，免提权；`Register-ScheduledTask` 因 non-admin UAC 被拒）。12-28 10:1x 重启复核已成功自启，但登录前/非交互会话休眠唤醒场景缺少 systemd 式守护；同期 `ASUS-HCX-Tunnel` 曾因 `0x800710e0` 休眠拦截断链近 1 小时、需人工 `schtasks /run`，说明华硕隧道与 GPU 均受 Windows 电源状态影响。
5. **[中] GPU 使用收益边界**：MX150 FP32 实测 0.84 TFLOPS、4GB；157 局量级 CPU 更划算，首次 GPU 请求 1932ms 含冷启动；服务无显式并发/队列上限，多个 `/similar`/`/bench` 并发会争抢单卡显存与算力，建议串行批量提交或限并发 1~2。
6. **[中] 权重与负载漂移**：probe 显示本机 proot 实测 w=0.79 vs 配置 0.25、腾讯云 Win load=9.00；正式跑分前后建议复跑 `--probe` 并记录到账本，避免把环境波动误判为引擎变化。

## 6. 结论

8 节点全部在线，华硕 WSL 实测单 worker 最快（w=1.00），集群 CPU 标称吞吐 +31.6%，400 对 tier5 理论 wall-time 下界约 6433s（较 8468.9s 改善约 24%）。但**华硕 GPU 不参与 dsh-cluster 调度**，仅作 WSL1 内可插拔相似检索后端；且**华硕与 WSL(i7) 当前均不可达 HCX:7101（ufw 白名单未含其出口 IP）**，若不先补白名单就跑正式 v3@v2，华硕分到的 95 对与 WSL(i7) 的 128 对会退化为 v2@v2 50% 伪对照，收益被可达性缺口吞掉。主控统一调度正式 400 对前，建议先完成只读白名单核对与补白决策，再统一开跑并按 `cluster-usage.jsonl` 记账、按 `bundleHash` 防漂移。
