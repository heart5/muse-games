# 文档索引（R4 重构后唯一入口）

## 当前权威
- `guandan-l0-governance.md` — L0 治理定调（受保护模块、铁律重分类、契约机制、R0–R5 结果）。
- `baseline.json` — 当前确定性基线卡（权威胜率、口径、容差）。
- `baseline-trend.jsonl` — 每次基线出数的趋势账本（追加写，不回头改）。

## 归档
`archive/` 下是重构前的全部简报与引擎版本史（含 125KB 的 `guandan-engine-versions.md`）。
它们只作考古，不再作为任何门禁或口径依据；文中出现的 77%/51%/49% 等历史胜率均已作废。

## 不要重建的坏习惯
- 不要再散落多份「铁律继承不变」简报。
- 不要把历史胜率写进正文当权威值——只追加到 `baseline-trend.jsonl`。
- 不要恢复 `.bak` 文件；旧版本在 git tag `legacy/pre-genesis` 里。
