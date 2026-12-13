#!/usr/bin/env node
// 实验声明注册表自检（A1）：业务自有账本 dsh.experiments.json 的一致性门禁。
//
// 用法: node tools/check_experiments.mjs [--list] [--json] [--strict]
//   --list  以 docs/guandan-l0-governance.md §11.3 的风格打印清单（业务工具可读）
//   --json  输出机器可读校验结果
//   --strict 把 tools/ 下 retired 默认 flag 名残留告警升级为失败（默认仅告警，不计失败）
// 退出码 0 = 账本自洽且与代码扫描一致；1 = 有缺口/漂移；2 = 账本不可用。
//
// 检查项：
//   1. schema / 公共字段 / 枚举合法 / id 与 key 一致 / flag 唯一
//   2. 覆盖治理 §11.3 的 20 组（GD_V2_C1~C4 计 4 条）+ P1-stageC 的 GD_EG_MAX4
//   3. status=retired 的项在 games/platform 生产源码中不得有 process.env[flag] 分支
//   4. readTiming=per-decision 的项不得在源码中以模块级 const 缓存（提示，不计失败）
//   5. tools/ 下 retired flag 作为默认名/透传残留 → 告警（--strict 时计失败）
//
// 本工具不写任何文件，不依赖 dsh-cluster，不改业务代码分支。

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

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

// 治理 §11.3 的权威清单：20 组 = 22 个独立 flag（C1~C4 合并成 1 组行）
// 另加 P1-stageC 退役的 GD_EG_MAX4（§11.3 扫描后新增，已按 §11.2 退役但仍须登记）
// 2026-12-10 追加 v2-tempo / v2-topguard（§11.3 清单外的新增活跃研究，一并登记）
// 合计 23 组 / 25 个独立 flag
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
];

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
  if (e.status === 'retired' && !e.evidence) fail('retired 必须附 evidence（结论落纸证据）');
  if (e.category === 'active-research' && !e.purpose) fail('活跃研究必须写明 purpose');
  if (e.report && !existsSync(join(ROOT, e.report))) fail(`report 路径不存在：${e.report}`);
}

// flag 唯一性
const seen = new Map();
for (const [key, e] of entries) {
  if (!e.flag) continue;
  if (seen.has(e.flag)) failures.push(`${key}: flag ${e.flag} 与 ${seen.get(e.flag)} 重复`);
  seen.set(e.flag, key);
}

// §11.3 覆盖：治理 20 组 + P1-stageC 退役的 GD_EG_MAX4（治理 §11.3 未列，A1 一并登记）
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
  console.log(JSON.stringify({ ok: !failures.length, count: entries.length, governanceFlagsCovered: govFlags.length, governanceGroups: 20, ledgerTotal: AUTHORITATIVE_FLAGS.length, failures, warnings, notes }, null, 2));
} else {
  console.log(`实验声明自检 | ${entries.length} 条 | §11.3 20 组/${govFlags.length} flag + EG_MAX4 追加 1 组`);
  for (const n of notes) console.log(`  NOTE ${n}`);
  for (const w of warnings) console.log(`  WARN ${w}`);
  for (const f of failures) console.log(`  BAD  ${f}`);
  console.log(failures.length ? `\n账本不一致：${failures.length} 项失败` : '\n账本自洽：字段完整、§11.3 20 组（22 flag）+ EG_MAX4 全覆盖、retired 无生产分支' + (warnings.length ? `；${warnings.length} 条 tools/ 残留告警（--strict 可升为失败）` : ''));
}
process.exit(failures.length ? 1 : 0);
