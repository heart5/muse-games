# guandan-rl fork 补丁（v3 潜渊引擎后端）

HCX `~/guandan-rl`（上游 `wlx7/guandan-rl`，MIT）被 muse-games v3 引擎依赖。
我们对 `src/py.rs` 做了最小侵入 fork，补丁固化在本目录，**上游升级时按此重放**。

## 补丁清单

| 补丁 | 基线（上游 HEAD） | 内容 | HCX 固化点 |
|---|---|---|---|
| `guandan-rl-setview-stage2.patch` | `e1a27d8`（2026-12-15 fork 时） | `set_view` 追加 `last_move`（12-15）+ 5 个可选参数 `history/played/last_player/passes/finished`（12-16 阶段2）。全部缺省 None = 旧清零语义，旧行为逐字节兼容 | 分支 `muse-patch`（commit `53f9534`），tag `muse-patch-1216` |

## 为什么需要

`set_view` 原版每请求强制 `g.played=[[0;54];4]` + `g.history.clear()`，导致 v3（RL）只看到
「空历史」→ A/B 44.8% 显著负向。阶段2（2026-12-16）把 `game.history` 喂进 RL 后 400 对
v3@v1 = 92.3%。详见 `reports/v3-stage2-history-1216.md` / `reports/v3-stage2-ab-result-1216.md`。

## 升级/重装流程（HCX）

```bash
# 1. 拉上游新代码（在 muse-patch 分支上 rebase，冲突仅可能落在 py.rs set_view 附近）
cd ~/guandan-rl
git fetch origin
git rebase origin/main        # 或 merge；muse-patch 只有一个补丁提交

# 2. 重编 wheel 并重装（conda lsp 环境，~1 分钟）
/etc/miniconda3/envs/lsp/bin/python -m maturin build --release
pip install --no-deps --force-reinstall target/wheels/guandan_rl-*.whl

# 3. 重启决策服务 + 验证
systemctl --user restart gd-decide.service
curl -s 127.0.0.1:7101/health     # {"ok":true,"model":"guandan-medium.pt"}

# 4. 端到端回归（本仓库）
node tools/v3_e2e_check.mjs       # 6/6 通过
```

## 备份链（历史）

- `~/guandan-rl/src/py.rs.bak`：12-15 加 last_move 之前（= 上游 e1a27d8 原版）
- `~/guandan-rl/src/py.rs.bak-s1`：12-16 加 5 参数之前（= 只有 last_move 的版本）
- 两者仅作考古，**权威是 git 分支 `muse-patch`**（可随时 `git checkout main -- src/py.rs` 回上游原版）。
