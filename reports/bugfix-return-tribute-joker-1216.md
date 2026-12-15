# 还贡死锁修复（王作贡牌）· 2026-12-16

## 现象
恢复牌局后，还贡阶段点「确定还贡」被拒，提示「还贡的牌必须小于所收贡牌（小）」，任何普通牌都还不出，还贡环节死锁。

## 根因（两会话独立复现，结论一致）
与"恢复"本身无关——恢复只是让流程走到还贡节点。真正根因是 B5「还贡必须小于所收贡牌」校验选错了比较量纲：

- `games/guandan/evaluation.js:43-45`：`naturalValue` 对王返回 **0**（顺子口径，王当百搭/不可用）；`cardValue` 才是贡还口径（小王 900 / 大王 1000 / 级牌 800 / 普通牌 2–14，`evaluation.js:36-40`）。
- `games/guandan/tribute.js:29-33` 的 `pickTributeCard` 用 `cardValue` 取最大贡牌且不排除王 → 持王时**进贡交王是合法的**。
- `tribute.js:104` `task.given = card` 把整张王对象（rank='小'/'大'）存入任务。
- 旧校验 `tribute.js:75`：`NV(card) >= NV(given)`，其中 `NV=naturalValue`。王作贡牌时 `NV(given)=0`，任何合法普通还贡牌 `NV≥2`，恒真 → 全部被拒，错误模板打印 `given.rank` 恰为「小」/「大」。
- 截图出现「（小）」反而证明 `given` 字段完整（若是裸字符串 `'小'`，`given.rank` 会是 undefined）。

## 修复（commit d3511b4 + 注释修正 6a202f2）
- `games/guandan/tribute.js:75`：比较量纲由 `naturalValue` 改为 `cardValue`，`if (given && cardValue(card, lv) >= cardValue(given, lv))`。普通点数贡牌「严格小于」语义不变；王作贡牌时任何合法普通牌都更小，约束自然成立，死锁解除。保留 given 缺省不校验的向后兼容。
- 新增 `rankLabel`，错误文案把裸「小」「大」映射为「小王」「大王」。
- `games/guandan/l0rules.test.js`：扩展 `tributeGame` 支持显式 `givenCard`，新增小王/大王各 2 条回归测试（普通还贡牌不再触发死锁错误 + 文案映射）。
- `games/guandan/L0_CONTRACT.json`：同步 tribute.js sha256 与 note。
- 顺手修正 `tribute.js:21` 错误注释（旧写"小王 20 大王 21"，实际 naturalValue 王=0——正是选错量纲的认知源头）。

## 验收
- `node --test games/guandan/l0rules.test.js`：12/12。
- `npm test`：235/235 单测通过、L0 契约 14/14、模块自检 16/16、实验声明账本自洽（42 条 / 37 flag）。
- 未改前端、未改文档体系；只动贡还规则 + 测试 + 契约。
- 本地与远端 HEAD：`6a202f2`，工作区干净。

## 部署（2026-12-16 07:32 CST 完成）
- 纯服务端修复，`public/` 无改动，按 `bump-assets.sh` 规矩无需升资源版本号（仍为 `?v=1797351406885`）。
- 生产机 HCX `deploy.sh`：pull-only（`3695de1` → `0e9772f`）+ 重启 + 健康检查；端到端验证 **23/23 通过**。
- 只读复核：生产 HEAD `0e9772f`；进程启动 `2026-12-16 07:32:59 CST`（晚于修复提交 `07:30`）；线上 `tribute.js:82` 已是 `cardValue(card, lv) >= cardValue(given, lv)` + `rankLabel`；公网 health 正常。线上还贡死锁已解除。
- 本地 / 远端 / 生产三者 HEAD 一致，工作区干净。
