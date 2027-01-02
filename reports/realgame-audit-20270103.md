# 掼蛋新近真人对局复盘（2026-12-30 / 2027-01-02，m147–164）

> 只读复盘：HCX 生产 `data/muse.db` 只读快照（`/tmp/prod_guandan_snapshot_0103.json`，164 场 / 14501 手）；本批新集 m147–164 共 18 场 1558 手，全部已结束，room_16，v3 / tier5 100%。P3 可观测性（`decision_context.meta.v3L0Post` / `tributeSource`）已于 12-30 上线，本报告首次覆盖其真实落库数据。未改生产代码/数据/服务。

## 1. 范围与 P3 数据完整性

| 项 | 数值 |
|---|---|
| 日期 | 2026-12-30 m147–152（6 场，363 AI 决策）；2027-01-02 m153–164（12 场，735 AI 决策） |
| 座位 | AI seat=[1,2,3]，人类 seat=0（18/18） |
| AI 决策 | 1098 手（505 play + 593 pass）+ 36 手贡还（17 进贡 + 19 还贡） |
| `tributeSource` | 36/36 完整：`shared-tribute-strategy` 19（全部 AI 还贡）；`aiTributeCard-fallback` 17（全部 AI 进贡） |
| `v3L0Post` | 4 条，全部 `no-lead-bomb`（m147 s57；m150 s76/s83/s85），均与回放重算一致；其余标签 0 |
| `v3Fallback` | 5 条，全部 `sanitize`（无 transport/fuse/payload/tribute） |
| 互斥 | 有 fallback 的 5 手均无 v3L0Post/tributeSource；有标签的 4 手均为 action=play 非炸 |

P3 字段仅出现在非 null 时、覆盖率 100%，与 `decision_context.js` 设计一致；`finish` 54 手无 decision_context（预期），人类 10 手贡还无 dc（预期）。

## 2. C4 / C1 机制质量（与 12-29 审计同口径）

- **C4 还贡（AI 19 次）**：还「2」**0/19**（上段 0/10，部署前 10/11=91%）；与 `chooseReturn` 逐手吻合 **19/19**（还队友 6/6 均 3–5「投桃报李」；还对手 13/13 均 6–9 中位牌「拆桥断后」）；平均 naturalValue **7.05**（队友 4.17 / 对手 8.38，上段 6.80）。C4 持续按预期工作。
- **C1 护栏**：P0 一把走完没走 0/1098；P2 领出炸弹空放 0/1098（新集 AI 领出炸弹仅 1 次 m163 s73，是 4 张炸收尾一把走完，非空放）；P1 炸活跃队友 0/1098（3 次压队友炸弹均 oppMin≤2，属合理阻拦）；E1 压已走完队友 3 例均在对手临门/仍有威胁下，按 12-29「非阻拦」口径为 0。
- **P3 标签命中**：4 个 `no-lead-bomb` 回合原始手牌确有炸弹（m147 s57 Q炸/J炸；m150 s76 J炸；s83 Q炸+K炸；s85 Q炸+K炸），实际打出 enumeratePlays 首个非炸替代（♥Q_0 / ♦4_0 / ♦8_1 / ♣Q_1），与 `postprocessL0` 逻辑一致。

## 3. 仍存失误（分母 AI play/pass = 1098）

| 项 | 本批 | 12-29 段（652） | 说明 |
|---|---|---|---|
| E5 非收官过炸弹 | **4/1098 = 0.36%**（505 出牌中 0.79%） | 0.92% | m147 s42、m152 s3/s11、m159 s6（m152 两例为同花顺）；flag 仍默认关（400 对 47.9% 中性略负） |
| E3 临门不顶 | **15/44 个该场景 pass**（占 AI 决策 1.37%） | 0.61% | 其中非炸可压 2 例（m152 s69 对手剩1 有 ♥A；m152 s73 对手剩0 有 ♣J，边界需复核），余 13 例仅能靠炸弹压 |
| partnerSteal 非炸压活跃队友 | **15 例 = 1.37%**（含炸弹 3） | 0.61% | 例：m148 s41、m150 s49、m160 s51（joker 压队友 A）。C1 P1 只让炸弹不让非炸——**当前最大可做的一块** |
| P3 观测：sanitize 误拒 | 5 例中 2 例为领出对子被拒（m148 s63 ♦2♥2、m154 s77 ♠3♦3） | — | 这 2 手本平台都合法，应是 guandan-rl 输出被 sanitize 拒后回退 v2；回退动作本身合理，但属合法动作误拒 |

## 4. 胜负（小样本，仅陈述）

AI 队（seat 1,3）胜 **14/18 = 77.8%**，Wilson 95% CI [54.8%, 91.0%]；按日 12-30 6/6、01-02 8/12。对比 12-29 集 pre(121–146) 16/25=64%、post(136–146) 7/11=63.6%、older 2/11=18.2%；new vs post z=0.83，不显著。真实小样本不作提升结论。

## 5. 优化候选（均仅提议，未实现）

1. **P1 — 非炸压队友抑制（partnerSteal 15 例 = 1.37%）**：可仿 C1 P1 在 `games/guandan/engines/v3.js:postprocessL0()` 增一条：队友领出且活跃（队友剩牌>0）、对手未临门（oppMin>2）、当前非炸、若枚举存在 pass 合法选项且非一把走完，则优先 pass。须新 per-decision flag + 本批 15 例回放切片 + 400 对 `v3@v3` 镜像 A/B；风险是误让队友被对手压，不达正向门槛不改默认。
2. **P2 — E3 临门顶牌策略**：非炸可压 2 例 + 炸弹压制 13 例的权衡；先做切片归因（是否头游/炸弹存量/档位）再定 L0 或 RL 奖励，不宜硬规则。
3. **P3 — sanitize 误拒 2 例**：`v3.js:sanitizeMove` 加 `rejectKind` 观测（如 `rejectKind: 'illegal-output'` 与原因），成本低、便于定位 guandan-rl 输出对本平台合法动作（领出对子）的误拒。
4. **P4 — E5 维持默认关**：本集 0.36%（4 例），如需再验证先做碎片回放切片，不投大算力。

## 6. 结论

- C4 生产默认开的机制级收益持续成立（还贡不再送 2，19/19 双模式），胜率层面仍小样本不显著，与 400 对镜像 A/B 中性一致。
- C1 护栏 P0/P1/P2 在 1098 个 AI 决策里零失误，P2 标签 4 次都与回放一致。
- **下一步性价比最高的是 P1 非炸压队友抑制**（1.37%，15 例），其次 P3 sanitize 观测（低成本），E3 做切片归因。

## 7. 追加（2027-01-03 02:5x）：sanitize 拒绝原因可观测性 `v3SanitizeReject`

- 实现（`c9b3d23`，纯观测零决策变化）：`v3.js:sanitizeMove(game, seat, move, reject)` 对 6 类拒绝给出 `rejectKind`：`malformed` / `empty-cards` / `pass-on-lead` / `card-map` / `identify-throw` / `unidentified` / `cannot-beat`；`decide()` 在 sanitize 回退时以 `withFallback(..., 'sanitize', { v3SanitizeReject })` 附带，`ws.js` → `decision_context.meta.v3SanitizeReject` 落库（仅 sanitize 回退时落键）；`arena_core` `diag.v3SanitizeReject` 直方图供 A/B 诊断。
- 复现排查：对 m148 s63（level5 领出 ♦2♥2）按本平台 `sanitizeMove([2,1,[3,1]])` 实测**通过**（identify=pair），`typeToCards` 对两不同花色同点数映射正常（card_type=rank*4+suit 不同）；`/decide` 对一对 3 返回 `[2,1,[4,7]]` 也是两不同类型。故 2 例误拒的原因不是牌型或映射，而是 **guandan-rl 当时返回的 `move` 具体内容异常**（如 key/编码不一致等），下一步靠 `v3SanitizeReject` 真实落库定位。
- 门禁：`npm test` 357/357（新增 2 测试：6 类 rejectKind 归因 + meta 仅非 null 落键）、`check_experiments` 0、`check_determinism` 12/12；生产 `c9b3d23` 重启 + `verify_deploy` 27/27 PASS。
