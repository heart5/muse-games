# v3 潜渊 阶段2：把对局历史喂给 RL（2026-12-16）

> 用户定调：「v3 虽是派送（外包）代码也要纳入既有体系——复用底座、共享模块；独立的是性格/策略，共享的是底座/公共设施」。阶段2 目标：把 `game.history` 送进 guandan-rl 的 RL 输入，修正此前「历史恒空」的根因。
> 做法：HCX 上 guandan-rl Rust `set_view` 加 5 个可选参数 → 重编 `_core` → `gd_decide_server.py` 透传 → v3.js `gameToPayload` 补历史（flag 默认关）→ 门禁/登记 → 400 对 A/B（待跑）。

## 一、根因链（S0 只读核实，HCX）

| 层 | 丢在哪 | 证据 |
|---|---|---|
| 数据源 | **不丢**，`game.history` 记全动作 | `game.js:61` 初始化；`:124` anti_tribute / `:173-176` tribute,return / `:204` pass / `:234` play / `:239` finish |
| node 侧序列化 | `gameToPayload` 只发 `{level,current,hands,last}` | `engines/v3.js:152-170`（旧），无 history |
| Python 服务 | 每请求 `set_view(..., [], False, [0,0], 1, [], 0, lm)`，tribute/anti 写死 | `tools/gd_decide_server.py:56-57`（旧） |
| Rust `set_view` | `g.dealt=hs; g.played=[[0;54];4]` 清零；`last_player=current`、`passes=0`、`finished.clear()`、`history.clear()` | HCX `~/guandan-rl/src/py.rs:205-227` |
| 模型输入 | `encode_state` 的 `unseen()`+3 对手 `played` 108 位才是「已出牌」真源；`dealt` **不参与任何特征**；`history` 走 LSTM（FastNet `init_root_lstm` 读 `g.history`，`fastnet.rs:721-747/841-863`） | `features.rs:183-192,195-266,281-296`；`fastnet.rs` |
| 训练侧 | `encode_history(&g, me, ...)` 用同一 `g.history` | `venv.rs:119`、`search.rs:550/602` |

**S0 探针实测**：同局面 1 步历史 vs 清零 → max|q|=0.106、argmax 未变；state 差 5 字节（unseen 2 + played 1 + count 2）→ 证明「光补 history 不补 played 是半真状态」。

**关键判据**：模型 `dims()=(1576,128,140,446)`；`encoder` 实际走 `_core.FastNet.evaluate_game`（`agents.py:332-334`）；`HIST_LEN=128`，模型 `hist_len=96`（右对齐截断）。

## 二、S1 Rust `set_view` 改造（HCX `~/guandan-rl/src/py.rs`）

签名追加 5 个可选参数（全部在 `last_move` 之后、默认 None ⇒ 旧 11/12 位置参数调用全兼容）：

```rust
#[pyo3(signature = (..., last_move = None,
                    history = None, played = None, last_player = None,
                    passes = None, finished = None))]
fn set_view(..., last_move: Option<PyMove>,
            history: Option<Vec<(u8,u8,u8,Vec<u8>)>>,   // (player,kind,key,cards)
            played: Option<Vec<Vec<u8>>>,                // 4 人 card index 列表
            last_player: Option<u8>, passes: Option<u8>, finished: Option<Vec<u8>>)
```

语义：`Some` 写入对应字段（`played` 逐卡 `c<54 && 计数<2` 校验后 `g.played[p][c]+=1`，与 `features.rs cards108` 的 >=1/>=2 两位口径一致）；`None` 保持旧的清零/默认（`last_player=current`、`passes=0`、`finished` 空、`history.clear()`）。

- 基线 HEAD `e1a27d8`；备份 `src/py.rs.bak-s1`（改动前）、`src/py.rs.bak`（12-15 加 last_move 前）。
- 重编：`maturin build --release` → `guandan_rl-1.16.1-cp39-abi3-manylinux_2_31_x86_64.whl`（1m08s，零错误）→ `pip install --no-deps --force-reinstall` → `systemctl --user restart gd-decide.service`。
- **探针**（`/tmp/probe_s1.py`）：dims 不变；新签名可调；20 步历史+played+last_player+passes vs 全清：**max|dq|=0.3512、argmax 翻转**（空→pass；有历史→一对）；1 步历史 0.1477、纯 played 0.1439；耗时无膨胀（~44ms，远低于 6s/5s 超时）；11/12 位置参数旧调用兼容。

## 三、S2 服务端透传（本仓库 `tools/gd_decide_server.py` 与 HCX 同源）

- `decide(req)` 新增可选字段：`history`、`played`、`lastPlayer`、`passes`、`finished`（缺省 None=旧清零语义，向后兼容）。
- `history` 客户端发 `[seat, [card_type]]`（本平台不掌握 guandan-rl 枚举）；服务端用 `_core.classify_cards` 反推 `(kind,key)` → `set_view(player,kind,key,cards)`，与 `last` 同一条路、零手写映射。
- 已同步 HCX 并重启；旧 payload `/decide` 200，新 payload 200（带 history 出牌不同）。

## 四、S3 v3.js `gameToPayload` 补历史

- flag `GD_V3_HISTORY`（`resolveV3History(env)`）：**初版默认关**（关时返回原基对象、逐字节等价，单测断言 `Object.keys` 仍为 4 个）；**2026-12-16 用户拍板采纳后改为默认开**（未设 env→带历史，`=0` 显式关闭→回到空历史等价）。
- 开时追加：
  - `history`: 未出口的 play 条目 `[seat, [card_type]]`（服务端反推 kind/key）
  - `played`: 4×`[card_type]`（从 history 的 play 累计）
  - `lastPlayer`: `game.lastPlaySeat`（缺则 seat）
  - `passes`: `game.passCount || 0`
  - `finished`: `game.finished` 拷贝
- `games/guandan/v3.test.js` 新增 4 项（resolveV3History、=0 等价、开时字段、history/played 一致）；**16/16 通过**（原 12 项不变；采纳默认开后断言同步翻转）。

## 五、S4 验证

- **e2e**（经 SSH 隧道 `-L 17101:127.0.0.1:7101`，因手机公网 IP 走 IPv6 不在 HCX ufw 7101 白名单，公网 7101 超时）→ **6/6 通过**。
- flag 开/关对照（同局面走真实服务）：耗时 480ms/501ms，无膨胀。
- 直连服务对照（带 vs 不带 `history/played`）：输出**不同**（带历史出五张，无历史出一对）→ 历史链路真生效。
- 确定性：初版 `GD_V3_HISTORY` 默认关时不受影响；采纳后默认开属有意行为变更（见 ab-result 报告）。

## 六、S5 登记与门禁

- `dsh.experiments.json` 新增 `v3-history`（flag=GD_V3_HISTORY, engine=v3, pairing=mirror-seed, tier=5, selfcheck.minPairs=400, probe=true, status=active → `check_experiments --strict` 通过；账本 45 条、权威清单 40 flag）。
- `tools/check_experiments.mjs` AUTHORITATIVE_FLAGS 加 `GD_V3_HISTORY`，计数注释 39→40 / 44→45。
- `dsh.cluster.json` 5 处 `envPassthrough` 补 `GD_V3_HISTORY`。

## 七、S6 待跑（下一步）

- 400 对 `v3@v1` 配对镜像 tier5（`tools/v3_vs_v1_arena.mjs`），同 seed；开 `GD_V3_HISTORY=1`。
- 判据：CI 不跨 50% 且显著 >50% 才采纳；显著 <50% 回滚 flag；跨 50% 按治理退役。
- 注意：A/B 需连 HCX 决策服务；手机侧公网 7101 被 ufw 挡（IPv6 出口），需走 SSH 隧道或加放行。

## 八、风险与未决

1. `last_player`/`passes`/`finished` 语义是否与 guandan-rl 训练口径完全一致（探针只证「有差异」，未证「方向对」），需 A/B 看结果。
2. 历史截断：`HIST_LEN=128`，模型 `hist_len=96`；node 侧未裁剪（目前一手一条，正常对局 <100 条；极端长局需留意）。
   **→ 已量化关闭（2026-12-16）**：生产库 403 局 / 18,311 个决策点只读统计（`/tmp/probe_hist_dist.py`，
   match_actions 重建 buildHistory 口径），决策点历史条数 **max=61、p99=51**，per-match play 条目 max=62，
   **0 局超 96/128**；且右对齐 96 窗本身是训练口径（训练侧同窗口），截断即正确行为，无需 node 侧裁剪。
3. `played` 从 JS history 累计（不含进贡换牌的 played，因 tribute 不记 play）→ 与 guandan-rl `played` 口径需确认；进贡的牌本不在 played 里，合理。
4. fork 债务：`py.rs` 第二次 fork（last_move + 5 参数），无 git 分支记录；下次重装/升级需重做 patch。已留 `.bak-s1`。
