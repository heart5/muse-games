# guandan-rl 生产环境预演（变更 A）验证报告（2026-12-15）

> 定位：把 guandan-rl 部署到 HCX 生产机的**环境预演**，验证「生产环境能跑通 guandan-rl
> 决策链路」这一前提。**不碰生产服务进程**（muse-games / ws.js 未改动）。
> 这是「用 guandan-rl 替换生产引擎」路线中，接生产灰度（变更 B）之前的地基验证。

---

## 0. 一句话结论

**HCX 生产环境可跑通 guandan-rl，且延迟只有 51.6ms/次**（比本机 Termux 的 120ms 快一倍多）。
rust 工具链已装（用户级），x86_64 wheel 已编译并装入 conda `lsp` 环境，决策链路验证通过。

---

## 1. 环境事实（纠正此前的误判）

此前误以为 HCX 需"整套重装 torch/rust"，实为误判：

| 项 | 实际情况 |
|---|---|
| CPU 架构 | x86_64（与本机 Termux 的 aarch64 不同，wheel 需重编译）|
| Python | conda `lsp` 环境 **Python 3.10.18**（非系统 3.8）|
| torch / numpy | conda lsp 环境**已装**：torch 2.5.1 + numpy 1.26.4 ✅ |
| rust | 原本**无**，现已装 rustup 1.100.1（用户级 `~/.cargo`）|
| 磁盘 / 内存 | 15G 可用 / 10G 可用，充足 |

**复用结论**：torch/numpy 环境、模型文件（.pt，架构无关）、Python 源码**全部复用**；
唯一新增 = rust 工具链 + 重新编译 x86_64 wheel（abi3 稳定 ABI，兼容 Python 3.9+）。

---

## 2. 已完成的部署动作

1. **rust 安装**：`curl https://sh.rustup.rs | sh -s -- -y --profile minimal`
   → rustc/cargo 1.100.1，`stable-x86_64-unknown-linux-gnu`（用户级，不影响系统）。
2. **源码克隆**：HCX `git clone --depth 1 wlx7/guandan-rl`（commit e1a27d8）。
3. **模型传输**：`guandan-medium.pt`（13.3MB）经本机中转 scp 到 HCX
   （Termux 无法直连 HCX，`scp: Connection closed`）。
4. **编译**：`python -m maturin build --release`（conda lsp 的 python）
   → 产物 `guandan_rl-1.16.1-cp39-abi3-manylinux_2_31_x86_64.whl`，编译 1m52s。
5. **安装**：`pip install --no-deps --force-reinstall <wheel>` → 装入
   `~/.local/lib/python3.10/site-packages/guandan/`。

---

## 3. 验证结果

| 验证项 | 结果 |
|---|---|
| `_core` import + `dims()` | ✅ `(1576, 128, 140, 446)`，与 Termux 完全一致 |
| `Game` 构造 | ✅ 正常 |
| `set_view + choose` 决策链路 | ✅ 返回 `(2, 0, [0,1])`（对子），与 Termux 一致 |
| **决策延迟（HCX x86_64）** | ✅ **51.6ms/次**（20 次均值）|
| 桥接脚本 stdin/stdout | ✅ 返回 `{"id":1,"move":[2,0,[0,1]]}` |

**延迟对比**：

| 环境 | 决策延迟 |
|---|---|
| 本机 Termux（aarch64 手机 CPU）| ~120-140ms |
| **HCX（x86_64 服务器 CPU）** | **51.6ms** |

> HCX 更快的原因：服务器级 x86_64 CPU（AVX2 指令集 + 更高主频）对 fastnet 的
> Rust 推理加速明显，比手机 aarch64 快约 2.3 倍。

---

## 4. 关键部署路径记录（供变更 B 复用）

```bash
# HCX 上已就绪的环境
export PATH="$HOME/.cargo/bin:$PATH"        # rust 工具链
PY=/etc/miniconda3/envs/lsp/bin/python      # Python 3.10 + torch 2.5.1
MODEL=$HOME/.local/lib/python3.10/site-packages/guandan/models/guandan-medium.pt

# 决策服务脚本（stdin/stdout 原型，已传）
$HOME/guandan-rl/gd_bridge.py
```

---

## 5. 变更 B 第一步：常驻 HTTP 决策服务（已完成）

**服务**：`tools/gd_decide_server.py`（纯标准库 http.server，无第三方框架），
HCX 上以 `nohup` 后台运行，PID 2401869，端口 7101（`127.0.0.1` 仅本机）。

| 验证项 | 结果 |
|---|---|
| `GET /health` | ✅ `{"ok":true,"model":"guandan-medium.pt"}` |
| `POST /decide` | ✅ 返回 `{"move":[2,0,[0,1]]}`，与桥接脚本一致 |
| 端到端 HTTP 延迟（串行 20 次）| ✅ **中位 32.2ms**（21.9~55.6ms）|
| 并发 8 请求 | ✅ 全部成功，墙钟 56.8ms（≈最慢单请求，无串行排队）|

**并发结论**：ThreadingHTTPServer + 只读 fastnet，8 并发无排队、无错误。
生产并发量级（个位数房间）下吞吐绰绰有余。

**服务启动命令**（记录，供 systemd 化/重启复用）：
```bash
cd ~/guandan-rl && nohup /etc/miniconda3/envs/lsp/bin/python gd_decide_server.py \
  > /tmp/gd_decide.log 2>&1 &
# 就绪信号：日志出现 "guandan-decide-ready port=7101"
```

---

## 6. 结论与下一步

**变更 A + 变更 B 第一步（HTTP 决策服务）均完成**：生产环境可跑通 guandan-rl，
HTTP 服务稳定、延迟 32ms、并发安全。**仍未碰生产 ws.js**。

**下一步（变更 B 第二步，接生产灰度，需用户再次确认）**：
1. 生产 ws.js 加 flag 开关（复用 `dsh.experiments.json` 机制）+ HTTP 调用分支 +
   超时兜底（超时/失败回退现有引擎）。
2. 规则适配：拒绝 guandan-rl 可能打出的「纯百搭对三带二」（差异 2）。
3. 小流量灰度：仅指定房间/座位用 guandan-rl，埋点延迟与胜率。

**风险提示（接 ws.js 前必须明确）**：
- HTTP 跨进程引入网络边界，需设计超时（建议 200ms，实测 32ms 有 6x 余量）。
- 规则差异 2（纯百搭对三带二）需在适配层拒绝，否则 guandan-rl 可能打出你平台判非法的牌。
- 服务当前是 nohup 裸跑，接生产前应 systemd 化（或至少加进程守护），避免崩溃无人拉起。
