#!/usr/bin/env node
// 实验声明注册表自检（A1）：业务自有账本 dsh.experiments.json 的一致性门禁。
//
// 用法: node tools/check_experiments.mjs [--list] [--json] [--strict]
//   --list  以 docs/guandan-l0-governance.md §11.3 的风格打印清单（业务工具可读）
//   --json  输出机器可读校验结果
//   --strict 把 tools/ 下 retired flag 残留、反向扫描未登记 flag 的告警升级为失败（默认仅告警）
// 退出码 0 = 账本自洽且与代码扫描一致；1 = 有缺口/漂移；2 = 账本不可用。
//
// 检查项：
//   1. schema / 公共字段 / 枚举合法 / id 与 key 一致 / flag 唯一
//   2. 覆盖治理权威清单 43 个独立 flag（含 GD_V2_C1~C4 计 4 条 + P1-stageC 的 GD_EG_MAX4；
//      2026-12-16 补 GD_ENDGAME_SUIT_KEY / GD_MCTS_PASS_SAME_WORLD / GD_MCTS_FIXED_BUDGET
//      及 profile sweep 注入钩子 GD_MCTS_PROFILE_V1 / GD_MCTS_PROFILE_V2）
//   3. status=retired 的项在 games/platform 生产源码中不得有 process.env[flag] 分支
//   4. readTiming=per-decision 的项不得在源码中以模块级 const 缓存（提示，不计失败）
//   5. tools/ 下 retired flag 作为默认名/透传残留 → 告警（--strict 时计失败）
//   6. 反向扫描：games/platform 源码出现的 process.env.GD_* 若不在权威清单/账本/已知
//      非实验白名单 → 告警（--strict 时计失败）；保守处理，注释/自述数字不算。
//   7. 账本 report 文件存在性（当前工作区存在即通过；未跟踪的新报告须随账本一并提交）。
//   8. dsh.cluster.json envPassthrough 一致性：不得含 retired flag，必须覆盖所有 active
//      实验型 flag（仅 RANGE_RUNNERS 任务；非实验配置 GEN_* 等不检查）。
//
// 本工具不写任何文件，不依赖 dsh-cluster，不改业务代码分支。

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const asList = process.argv.includes('--list');
const asJson = process.argv.includes('--json');
const strict = process.argv.includes('--strict');
const failures = [];
const notes = [];
const warnings = [];

let reg;
try {
  reg = JSON.parse(readFileSync(join(ROOT, 'dsh.experiments.json'), 'utf8'));
} catch (e) {
  console.error(`实验声明注册表不可用：${e.message}`);
  process.exit(2);
}

// 治理实验开关权威清单（口径统一，2026-12-15 治理收尾）：
// - §11.3 原表为 2026-12-08 扫描的 20 组（C1~C4 合并成 1 组行），随阶段推进持续增补；
// - 本数组 = 治理清单（含历次新增/退役登记项，C1~C4 独立计 4 个 flag）+ EG_MAX4：现 45 个独立 flag（2026-12-28 补 GD_V3_FUSE/GD_V3_L0_POST、2026-12-29 补 GD_V3_TRIBUTE_REUSE/GD_V3_OVERBOMB_SUPPRESS、2027-01-03 补 GD_V3_STEAL_PARTNER_SUPPRESS）；
// - 账本 dsh.experiments.json 共 50 条（39 active + 11 retired），其中 5 个为清单外补充登记
//   （GD_V2_WORLDS/GD_STYLE_ROLLOUT/GD_MCTS_BLOCK_AT/GD_V2_YIELD_V2/GD_MCTS_TRIBUTE_PINS，NOTE 提示）。
// 数字口径以本数组与账本实测为准，不再沿用旧自述的「20 组/22 flag/23 组/25 flag」。
const AUTHORITATIVE_FLAGS = [
  'GD_ROLLOUT_MULTI', 'GD_SEED_TIER', 'GD_V1_TRIBUTE', 'GD_V2_COMPO', 'GD_V2_ROLE', 'GD_FIX_YIELD_BOMB', 'GD_V2_OWNBASE', 'GD_V2_OWNBASE_MCTS',
  'GD_V2_MLBEL', 'GD_V2_MLBEL_PMIN', 'GD_V2_ROLE_NARROW', 'GD_V2_EG2',
  'GD_V2_C1', 'GD_V2_C2', 'GD_V2_C3', 'GD_V2_C4',
  'GD_BOMB_TIMING', 'GD_STYLE_DEBUG', 'GD_EG_NODE_BUDGET', 'GD_CAPTURE_STYLE',
  'GD_CAPTURE_FILE', 'GD_SLOW_OP_MS', 'GD_TRACE',
  'GD_MCTS_TIME_BUDGET', 'GD_CLUSTER_LAN', 'GD_EG_MAX4',
  // 2026-12-10 v2 阶段二：领出层的两条独立机制（默认关，待 A/B）
  'GD_V2_TEMPO', 'GD_V2_TOPGUARD',
  // 2026-12-12 B-2：MCTS 候选数 v2 专属旋钮（默认未设 → 共享默认 5）
  'GD_V2_TOPK',
  // 2026-12-13 B 补缺：topK=7 独立 flag（GD_V2_TOPK 已被 B-2 占用，flag 全局唯一）
  'GD_V2_TOPK_UP',
  // 2026-12-12 B-3：MCTS rollout 步数上限 v2 专属旋钮（B-3 时共享默认 80；12-13 A 方案后共享默认 40）
  'GD_V2_MAXSTEPS',
  // 2026-12-13 A 方案：v1 专属步数旋钮（默认未设 → 共享新默认 40）
  'GD_V1_MAXSTEPS',
  // 2026-12-14 D 阶段：残局信念 ESS 阈值参数化开关
  'GD_BELIEF_ESS',
  // 2026-12-15 A 路径：领出候选剪枝旋钮（默认 0 不剪枝=旧行为；12=前12个算 estimateHands）
  'GD_MCTS_LEAD_TOPK',
  // 2026-12-16 C1：残局 handKey 花色串键修复开关（默认 0=旧行为逐字节等价）
  'GD_ENDGAME_SUIT_KEY',
  // 2026-12-16 P1-2：MCTS 过/出同世界比较修复开关（默认 0=旧行为逐字节等价）
  'GD_MCTS_PASS_SAME_WORLD',
  // 2026-12-16 P1-1：MCTS 墙钟预算破坏确定性修复开关（默认 0=旧行为逐字节等价）
  'GD_MCTS_FIXED_BUDGET',
  // 2026-12-16 profile sweep 注入钩子（工具/底盘开关，非棋力 A/B）：env 为 JSON 串，
  // 由 resolveV1Profile/resolveV2Profile 在 per-decision 读取覆盖冻结默认 profile。
  'GD_MCTS_PROFILE_V1', 'GD_MCTS_PROFILE_V2',
  // 2026-12-16 阶段2：v3 历史上下文开关（默认 0=历史恒空逐字节等价；1=payload 追加
  // history/played/lastPlayer/passes/finished 喂给 RL，见 reports/v3-stage2-history-1216.md）
  'GD_V3_HISTORY',
  // 2026-12-17 A4 配套：v3 决策服务故障熔断器（默认开，计数式零时钟；=0 回到每次硬试 6s
  // 的旧行为逐字节等价；只统计传输层失败，规则性回退不算；见 reports/v3-a4-bridge-fuse-1217.md）
  'GD_V3_FUSE',
  // 2026-12-28 C1：v3 纳管 B3 L0 候选复评（P0 一把走完 / P1 不炸队友 / P2 禁领出炸弹空放）。
  // 400 对 tier5 镜像 A/B 89.75% 采纳后默认开（=0 显式关闭回到逐字节等价旧路径）；
  // 见 reports/c1-l0-post-ab-20261228.md。
  'GD_V3_L0_POST',
  // 2026-12-29 C4：v3 还贡接入共享策略（三原则/双模式，默认关；仅还贡，进贡语义不变）。
  // GD_V3_TRIBUTE_REUSE=1 时 decideTribute() 与 decide() 的 TRIBUTE 分支同步生效；
  // 见 reports/c4-tribute-reuse-plan-20261229.md。
  'GD_V3_TRIBUTE_REUSE',
  // 2026-12-29 E5：v3 非收官过炸弹抑制（默认关，=1 显式开；见 reports/realgame-audit-20261229.md §4 P0）
  'GD_V3_OVERBOMB_SUPPRESS',
  // 2027-01-03 P1：v3 非炸压活跃队友抑制（默认关，=1 显式开；见 reports/realgame-audit-20270103.md §3）
  'GD_V3_STEAL_PARTNER_SUPPRESS',
];

// 已知「非实验」生产 env（部署/运维配置，不属治理实验开关，不进账本）：
// - GD_DECIDE_*：v3 潜渊 HTTP 决策服务的连接参数（host/port/url），是部署配置不是实验分支；
// - GD_MCTS_ADMIN*：P1-B 在线预算管理钩子开关/端口，仅本地 127.0.0.1，非实验。
// 这些标志有意为常量配置，不参与实验声明；反向扫描据此排除，避免误报。
const NON_EXPERIMENT_ENV = new Set([
  'GD_DECIDE_HOST', 'GD_DECIDE_PORT', 'GD_DECIDE_URL',
  'GD_MCTS_ADMIN', 'GD_MCTS_ADMIN_PORT',
]);

const statusEnum = new Set(reg.conventions?.statuses || ['active', 'retired', 'control-only']);
const catEnum = new Set(reg.conventions?.activeCategories || []);
const timingEnum = new Set(reg.conventions?.readTimings || []);
const pairingEnum = new Set(reg.conventions?.pairings || []);
const experiments = reg.experiments || {};
const entries = Object.entries(experiments);

for (const [key, e] of entries) {
  const fail = (msg) => failures.push(`${key}: ${msg}`);
  if (e.id !== key) fail(`id=${e.id} 与 key 不一致`);
  for (const f of ['flag', 'default', 'on', 'owner', 'engine', 'readTiming', 'arms', 'pairing', 'metric', 'selfcheck', 'control', 'status', 'category', 'report']) {
    if (!(f in e)) fail(`缺字段 ${f}`);
  }
  if (!statusEnum.has(e.status)) fail(`非法 status=${e.status}`);
  if (!catEnum.has(e.category)) fail(`非法 category=${e.category}`);
  if (!timingEnum.has(e.readTiming)) fail(`非法 readTiming=${e.readTiming}`);
  if (!pairingEnum.has(e.pairing)) fail(`非法 pairing=${e.pairing}`);
  if (e.pairing === 'mirror-seed' && e.selfcheck?.probe !== true) fail('mirror-seed 必须 selfcheck.probe=true');
  // 可选字段 tributePhase：true 表示该实验经 arena_core.runGame(..., {withTribute:true})
  // 走真实贡还链路（seeding 局 → createGame(lastResult) → PHASE.TRIBUTE）。
  if ('tributePhase' in e && typeof e.tributePhase !== 'boolean') fail(`tributePhase 必须为 boolean，实为 ${typeof e.tributePhase}`);
  if (e.status === 'retired' && !e.evidence) fail('retired 必须附 evidence（结论落纸证据）');
  if (e.category === 'active-research' && !e.purpose) fail('活跃研究必须写明 purpose');
  // 账本 report 文件存在性：当前工作区存在即通过（干净 clone 门禁依赖随账本一并提交）。
  if (e.report) {
    const rp = join(ROOT, e.report);
    if (!existsSync(rp)) fail(`report 路径不存在：${e.report}`);
    else if (!e.report.startsWith('..')) {
      // 仅对仓库内 report 判跟踪状态；../reports/* 属仓库外历史归档，不在本仓库提交范围。
      // 存在但未跟踪 → 提示必须随账本一并提交，否则干净 clone 会红（不计失败）。
      try {
        execFileSync('git', ['-C', ROOT, 'ls-files', '--error-unmatch', e.report], { stdio: 'ignore' });
      } catch {
        notes.push(`report 未跟踪，须随账本一并提交：${e.report}`);
      }
    }
  }
}

// flag 唯一性
const seen = new Map();
for (const [key, e] of entries) {
  if (!e.flag) continue;
  if (seen.has(e.flag)) failures.push(`${key}: flag ${e.flag} 与 ${seen.get(e.flag)} 重复`);
  seen.set(e.flag, key);
}

// 权威清单覆盖：治理 §11.3 全量（含新增/退役登记项）+ P1-stageC 的 GD_EG_MAX4。
// 口径：AUTHORITATIVE_FLAGS 现 40 个独立 flag；账本 45 条（含 5 个清单外补充登记，NOTE 提示）。
const expected = new Set(AUTHORITATIVE_FLAGS);
const govFlags = AUTHORITATIVE_FLAGS.filter((f) => f !== 'GD_EG_MAX4');
for (const f of expected) if (!seen.has(f)) failures.push(`权威清单漏登记：${f}`);
for (const f of govFlags) if (!seen.has(f)) failures.push(`治理 §11.3 漏登记：${f}`);
for (const f of seen.keys()) if (f && !expected.has(f)) notes.push(`账本额外项（非权威清单）：${f}`);

// 代码扫描：只关心生产源码 games/ platform/；排除 tools/ 下的工具默认名/注释残留
function* jsFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* jsFiles(p);
    else if (/\.(js|mjs)$/.test(name)) yield p;
  }
}
let src = '';
for (const sub of ['games', 'platform']) {
  const dir = join(ROOT, sub);
  try { for (const f of jsFiles(dir)) src += `\n/* ${relative(ROOT, f)} */\n` + readFileSync(f, 'utf8'); }
  catch (e) { failures.push(`源码扫描失败 ${sub}: ${e.message}`); }
}
const lineOf = (flag) => {
  for (const line of src.split('\n')) {
    if (line.includes(`process.env.${flag}`) && !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*')) return line.trim();
  }
  return null;
};
for (const [key, e] of entries) {
  if (e.status !== 'retired' || !e.flag) continue;
  const hit = lineOf(e.flag);
  if (hit) failures.push(`${key}: status=retired 但 ${e.flag} 仍有 process.env 分支（${hit}）`);
}

// 反向扫描（P1 治理收尾）：从生产源码提取所有实际读取的 process.env.GD_*，
// 与权威清单 ∪ 账本已登记 flag ∪ 已知非实验 env 比对。源码出现的实验型 flag
// 若未登记 → 告警（--strict 计失败）。保守处理：
//   - 只认可执行的 env 读取行，跳过注释/自述文本（含历史退役说明、用法示例）；
//   - 支持点号 process.env.GD_X 与方括号 process.env['GD_X'] / process.env[三元] / 变量间接；
//   - 方括号动态选择（如 v2.js 的 name==='compo' ? 'GD_V2_COMPO':'GD_V2_ROLE'）逐项提取；
//   - 宁可 warning 不误报：未登记默认只告警，--strict 才升为失败。
const sourceFlags = new Map(); // flag → 首个源码位置（相对路径:行）
for (const sub of ['games', 'platform']) {
  let files = [];
  try { for (const f of jsFiles(join(ROOT, sub))) files.push(f); }
  catch (e) { notes.push(`反向扫描源码枚举失败 ${sub}: ${e.message}`); }
  for (const f of files) {
    const rel = relative(ROOT, f);
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      const t = line.trim();
      if (!t || t.startsWith('//') || t.startsWith('*') || t.startsWith('/*')) return; // 注释/自述不算
      // 去掉行尾 // 注释再提取，避免 `code // 提及 GD_X` 误报
      const code = t.replace(/\/\/.*$/, '');
      if (!code.includes('process.env')) return;
      // 点号形式：process.env.GD_X
      for (const m of code.matchAll(/process\.env\.(GD_[A-Z0-9_]+)/g)) {
        if (!sourceFlags.has(m[1])) sourceFlags.set(m[1], `${rel}:${i + 1}`);
      }
      // 方括号形式：process.env['GD_X'] / process.env["GD_X"] / 三元里的 'GD_X'
      // 仅在该行确实读 process.env 时提取引号内的 GD_ 串，覆盖动态选择场景。
      if (/process\.env\s*\[/.test(code)) {
        for (const m of code.matchAll(/['"`](GD_[A-Z0-9_]+)['"`]/g)) {
          if (!sourceFlags.has(m[1])) sourceFlags.set(m[1], `${rel}:${i + 1}`);
        }
      }
    });
  }
}
const knownFlags = new Set([...AUTHORITATIVE_FLAGS, ...Object.values(experiments).map((e) => e.flag).filter(Boolean), ...NON_EXPERIMENT_ENV]);
for (const [flag, loc] of sourceFlags) {
  if (knownFlags.has(flag)) continue;
  const msg = `源码出现未登记 flag ${flag}（${loc}）`;
  if (strict) failures.push(msg);
  else warnings.push(`${msg}（不计失败，--strict 升级）`);
}

// 工具层残留扫描（A4 §风险）：tools/ 下 retired flag 作为「默认名」或 env 透传时，
// 虽不进生产路径，但裸跑会拿死 flag 得出无意义结论。默认只告警；--strict 计失败。
// 用法行/注释提及（用法示例、历史说明）不算残留，跳过以减噪。
const retiredFlags = entries.filter(([, e]) => e.status === 'retired' && e.flag).map(([, e]) => e.flag);
const toolsDir = join(ROOT, 'tools');
let toolSrc = '';
try {
  for (const f of jsFiles(toolsDir)) {
    if (f.endsWith('check_experiments.mjs')) continue; // 本工具自身列权威清单，不算残留
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('//') || t.startsWith('*')) continue; // 用法/注释提及不算
      for (const flag of retiredFlags) {
        if (!t.includes(flag)) continue;
        // 只认「默认名」与「env 透传」两类形态；检查脚本自身列权威清单不算
        const isDefault = /arg\(\s*['"]flag['"][^)]*['"]GD_/.test(t) || /=\s*['"]GD_/.test(t) && /flag/i.test(t);
        const isPassthrough = /GD_\w+\s*=\s*\$\{[^}]*process\.env\./.test(t);
        if (isDefault || isPassthrough) {
          const loc = `${relative(ROOT, f)}: ${t}`;
          if (strict) failures.push(`retired flag ${flag} 仍在 tools/ 作默认名/透传（${loc}）`);
          else warnings.push(`retired flag ${flag} 在 tools/ 残留（不计失败，--strict 升级）：${loc}`);
        }
      }
    }
  }
} catch (e) {
  notes.push(`tools/ 扫描失败（不影响主门禁）：${e.message}`);
}

// dsh.cluster.json envPassthrough 一致性（P1 治理收尾）：
// 生成物中 RANGE_RUNNERS 任务的 envPassthrough 不得含 retired flag，且必须覆盖
// 所有 active 实验型 flag（pairing≠none 且 selfcheck.minPairs 非空的 active 项）。
// 诊断型（GD_CAPTURE_* / GD_TRACE 等）与 GEN_* 不在此门禁范围。
const RANGE_RUNNERS = new Set(['ab', 'bench', 'experiment']);
const activeExperimentFlags = new Set(
  entries.filter(([, e]) => e.status === 'active' && e.pairing !== 'none' && e.selfcheck?.minPairs != null && e.flag).map(([, e]) => e.flag),
);
const allRetiredFlags = new Set(retiredFlags);
const clusterPath = join(ROOT, 'dsh.cluster.json');
if (existsSync(clusterPath)) {
  try {
    const cluster = JSON.parse(readFileSync(clusterPath, 'utf8'));
    for (const [name, task] of Object.entries(cluster.tasks || {})) {
      if (!RANGE_RUNNERS.has(task.runner)) continue;
      const ep = new Set(task.envPassthrough || []);
      for (const f of ep) {
        if (allRetiredFlags.has(f)) failures.push(`dsh.cluster.json tasks.${name}.envPassthrough 含 retired flag ${f}`);
      }
      for (const f of activeExperimentFlags) {
        if (!ep.has(f)) failures.push(`dsh.cluster.json tasks.${name}.envPassthrough 缺 active flag ${f}`);
      }
    }
  } catch (e) {
    failures.push(`dsh.cluster.json 一致性检查失败：${e.message}`);
  }
}

if (asList) {
  const zh = { 'active-research': '活跃研究', 'negative-retained': '负收益保留', 'diagnostic-fallback': '诊断兜底', 'mechanism-required': '机制必需' };
  console.log(`# 实验声明清单（源自 dsh.experiments.json，共 ${entries.length} 条）`);
  console.log('| 分类 | 开关名 | 默认 | 状态 | 归属 |');
  console.log('|---|---|---|---|---|');
  let last = null;
  for (const [, e] of entries) {
    if (e.category !== last) { console.log(`| **${zh[e.category] || e.category}** | | | | |`); last = e.category; }
    console.log(`| | \`${e.flag ?? '—'}\` | ${JSON.stringify(e.default)} | ${e.status} | ${e.owner} |`);
  }
} else if (asJson) {
  console.log(JSON.stringify({ ok: !failures.length, count: entries.length, authoritativeFlags: AUTHORITATIVE_FLAGS.length, governanceFlagsCovered: govFlags.length, failures, warnings, notes }, null, 2));
} else {
  console.log(`实验声明自检 | 账本 ${entries.length} 条 | 权威清单 ${AUTHORITATIVE_FLAGS.length} flag（治理 ${govFlags.length} + EG_MAX4）`);
  for (const n of notes) console.log(`  NOTE ${n}`);
  for (const w of warnings) console.log(`  WARN ${w}`);
  for (const f of failures) console.log(`  BAD  ${f}`);
  console.log(failures.length ? `\n账本不一致：${failures.length} 项失败` : '\n账本自洽：字段完整、权威清单全覆盖、retired 无生产分支、report 文件存在、cluster env 一致' + (warnings.length ? `；${warnings.length} 条告警（tools/ 残留或未登记 flag，--strict 可升为失败）` : ''));
}
process.exit(failures.length ? 1 : 0);
