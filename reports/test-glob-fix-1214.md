# 测试覆盖漏洞修复 · `npm test` 的 glob 未加引号（2026-12-14）

> 定位：修 `package.json` 里 `test` 脚本的 glob 展开缺陷。**一行改动，零逻辑变更。**
> 发现于 T1-S3 阶段（`reports/t1-s3-sampling-integration-1214.md` §5）。

---

## 1. 问题

```json
"test": "node --test platform/**/*.test.js games/**/*.test.js && ..."
```

这行命令里 `**` 没有加引号，会被 **bash 先展开**，而 bash 默认 `globstar` 关闭 →
`**` 等价于 `*` → 只匹配**一级子目录**下的 `*.test.js`。

结果：**深层目录的测试文件从未被 `npm test` 执行过**。

## 2. 受影响文件（5 个，全部此前从未跑过）

| 文件 | 保护什么 |
|---|---|
| `games/guandan/capabilities/tribute_strategy.test.js` | 还贡策略积木 |
| `games/guandan/engines/shared/decision_base.test.js` | **CFG 五档数值 + 让权语义**（v1 决策基座契约） |
| `games/guandan/engines/shared/mcts_tribute.test.js` | T1 进贡先验（本次新增） |
| `games/guandan/engines/v2/base.test.js` | v2 底座 |
| `games/guandan/engines/v2/stage2.test.js` | v2 第二期 |

> 其中 `decision_base.test.js` 直接锁定 `CFG[2].bombFloor=0.80`、`CFG[3].blockAt=3`、
> `CFG[4].mcts=true`、`CFG[5].belief=true` 等关键数值 —— **这些保护此前是"纸面存在、实际没跑"**。

## 3. 修复

```diff
- "test": "node --test platform/**/*.test.js games/**/*.test.js && ..."
+ "test": "node --test \"platform/**/*.test.js\" \"games/**/*.test.js\" && ..."
```

加引号后由 **node 自己的 glob 解析器**处理，`**` 才真正递归。

## 4. 验证

| 项 | 修复前 | 修复后 |
|---|---|---|
| `npm test` 跑的测试数 | **114** | **155** |
| 通过 | 114 | **155** |
| 失败 | 0 | **0** |
| 契约 | 14/14 | 14/14 |
| L0 模块自检 | 16/16 | 16/16 |
| 实验声明 | 37 条自洽 | 37 条自洽 |

**关键结论：新纳入的 41 个断言全部通过**——说明这 5 个文件一直是健康的，
只是没人执行。没有掩盖着失败，但**保护是失效的**（回归了也没人知道）。

## 5. 为什么这是独立变更

- 只改 `package.json` 一个 JSON 字段，不涉及任何业务逻辑；
- 但**扩大了门禁范围**，属于治理层面的变更，与 T1 实验应分开提交；
- 无行为变化风险：`npm test` 不进生产决策路径。

## 6. 教训

> **门禁脚本自己也要被门禁检查。** 一个静默失效的测试命令，比没有测试更危险——
> 它让人以为"测试都过了"。
> 排查方法很直接：`npm test` 报的 `tests 114` 与 `node --test "games/**/*.test.js"` 报的
> 数不同，就说明有文件没被采集。

## 7. 建议的常态化核对

```bash
# 应等于两处之和；不等说明 glob 又被展开坏了
npm test 2>&1 | grep '^ℹ tests'
node --test "platform/**/*.test.js" "games/**/*.test.js" 2>&1 | grep '^ℹ tests'

# 列出所有测试文件，与上面数字比对
find . -name '*.test.js' -not -path './node_modules/*' | wc -l
```
