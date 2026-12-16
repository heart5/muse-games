# 工具底盘打扎实 · 阶段收尾（2026-12-16）

> 用户定调：「先把工具底盘打扎实，然后再优化三个引擎，尤其是第三个，要纳入体系」。本批完成 profile sweep 工具、v3 纳管 A 类、P0 结构健壮性三块，均为结构性/工具性改动，不改棋力、不改生产默认行为。

## 一、已完成三批

| 批次 | 内容 | 性质 | 提交 |
|---|---|---|---|
| P0 结构健壮性（前序） | profile schema 校验、补测试、清死代码、env 集中、可插拔插槽 | 逐字节等价、免 A/B | 03160c9 |
| T1 profile sweep 工具 | 新增 `tools/profile_sweep.mjs` + `PROFILE_SWEEP.md`，复用 ab_core/cluster，默认 profile 恒对照，门槛与账本一致 | 纯新增工具 | 2d4d04b（含在推送批次） |
| T2 v3 纳管 A 类 | V3_PROFILE/V3_CAPABILITIES 对齐、L0 校验复用、env 归口、12 项专属单测、契约 hash 同步 | 逐字节等价、免 A/B | 80f2659 |

## 二、验收（主控独立复跑）

- `npm test`：**258/258**（基线 246 + v3 12 项）；契约 14/14、L0 模块 16/16、实验账本自洽（42 条 / 37 flag）。
- `node tools/check_determinism.mjs --groups`：**12/12** 组两次逐字节一致。
- profile sweep `--dry-run`：EXIT=0，CLI/命令生成/env 派生（GD_MCTS_PROFILE_V1/V2）正确。
- 逐字节等价证据：v3 全部非 Python 纯函数改前/改后快照 SHA-256 `18251d9e…cf3a9` 一致；P0 基线 SHA-256 `428cc429…d1941` 一致。

## 三、工具底盘的最后一环（T3 完成 + T4 登记中）

- **T3 注入钩子（已完成）**：v1/decision.js、v2/base.js 新增 `resolveV1Profile/resolveV2Profile(env)`，读 `GD_MCTS_PROFILE_V1/V2`（JSON 字符串），默认无 env 时**直接返回同一冻结 profile 对象**（零拷贝、逐字节等价），有 env 时经 schema 归一化覆盖（非法键/值回退默认、JSON 解析失败只 warn 不崩）。新增 12 项单测。**npm test 270/270**（基线 258 + 12），确定性 12/12，逐字节等价有同 seed 三场景 JSON 级证据。
- **T4 登记（进行中）**：把两个底盘 flag 登记进 `dsh.experiments.json` / `check_experiments.mjs` 权威清单 / `dsh.cluster.json` envPassthrough。用途：让 sweep 子进程在集群侧透传注入值，且 env 键名不再靠拼接规避 `--strict` 反向扫描。status=active、pairing=none（注入开关，非棋力实验本体）。

## 四、状态与后续

- 本地/远端/生产 HEAD `751c3b3`，工作区干净。
- **已部署（2026-12-16 08:55 CST）**：生产机 `deploy.sh` pull-only（`0e9772f` → `751c3b3`）+ 重启 + 健康检查，端到端验证 **23/23 通过**；只读复核：进程启动 08:55:05 CST 晚于提交、线上含 env 钩子与 V3_PROFILE、公网 health 正常。public/ 无改动，资源版本号仍 `?v=1797351406885`，无需 bump。
- 底盘完成后进入三引擎优化阶段，重点 v3：
  - v3 纳管 A 类已完成（本批）；A4 契约定性文档主控后续补。
  - v3 阶段2（喂历史给 RL，改 Rust set_view）是 B 类行为改动，需单独立项 + 400 对 A/B。
  - v1/v2 profile 调参：用 profile_sweep 工具跑，先登记实验旗 + 注入钩子（T3）。
- 权威路线图：`reports/mcts-optimization-roadmap-1216.md`；用户定调见其 §五点五。
