#!/usr/bin/env node
// B5 · 退役候选生成器（机器化 A4 的人工三清理判断）
//
// 职责边界：只输出「候选清单」供人工确认；绝不自动改代码、标退役、改契约哈希或生成 commit。
// 前置门禁：先跑 tools/check_experiments.mjs --strict --json；失败即拒绝输出（与 A4 口径一致）。
// 扫描判据：生产分支命中行 / tools/ 残留均复用 check_experiments.mjs 的判据，不另造。
//
// 用法：
//   node scripts/generate_retirement_candidates.mjs          # 默认人读表格
//   node scripts/generate_retirement_candidates.mjs --json   # 机器消费
//   node scripts/generate_retirement_candidates.mjs --ledger /path/to/dsh.experiments.json
//
// 退出码 0 = 门禁通过且清单生成；1 = 门禁失败/自检不一致（拒绝输出）；2 = 账本不可用。
// 本工具不写任何文件，不依赖 dsh-cluster，不解析 GD_* 语义。

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = join(SCRIPT_DIR, '..');
const asJson = process.argv.includes('--json');

function parseArgs() {
  const o = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (k === 'json') { o[k] = true; continue; }
    o[k] = process.argv[++i];
  }
  return o;
}
const args = parseArgs();
const LEDGER_PATH = args.ledger || join(REPO, 'dsh.experiments.json');
const GATE = join(REPO, 'tools', 'check_experiments.mjs');
const CONTRACT_PATH = join(REPO, 'games', 'guandan', 'L0_CONTRACT.json');

const die = (msg, code = 1) => { console.error(`生成失败：${msg}`); process.exit(code); };

// ---- 1. 前置门禁：--strict（口径与 A4 / npm test 一致，不另造判据） ----
const gateRun = spawnSync(process.execPath, [GATE, '--strict', '--json'], { encoding: 'utf8' });
if (gateRun.error) die(`调用 --strict 门禁失败：${gateRun.error.message}`);
let gate;
try { gate = JSON.parse(gateRun.stdout); }
catch (e) { die(`--strict 门禁输出不可解析：${e.message}（stderr: ${gateRun.stderr?.trim() || '空'}）`); }
if (gateRun.status !== 0 || gate.ok !== true) {
  die(`--strict 门禁未通过（exit ${gateRun.status}），拒绝输出候选清单。failures: ${JSON.stringify(gate.failures || [])}`);
}

// ---- 2. 账本 & 契约 ----
let reg, contract;
try { reg = JSON.parse(readFileSync(LEDGER_PATH, 'utf8')); }
catch (e) { die(`账本不可用：${e.message}`, 2); }
try { contract = JSON.parse(readFileSync(CONTRACT_PATH, 'utf8')); }
catch (e) { die(`L0_CONTRACT 不可用：${e.message}`, 2); }
if (reg.schema !== 'guandan-experiments/v1') die(`账本 schema 不符：${reg.schema}`, 2);
const experiments = reg.experiments || {};
const entries = Object.entries(experiments);
const contractFiles = contract.files || {};

// ---- 3. 扫描逻辑：与 check_experiments.mjs 完全同判据 ----
function* jsFiles(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* jsFiles(p);
    else if (/\.(js|mjs)$/.test(name)) yield p;
  }
}
let prodSrc = '';
for (const sub of ['games', 'platform']) {
  const dir = join(REPO, sub);
  try { for (const f of jsFiles(dir)) prodSrc += `\n/* ${relative(REPO, f)} */\n` + readFileSync(f, 'utf8'); }
  catch (e) { die(`生产源码扫描失败 ${sub}: ${e.message}`); }
}
// 生产分支命中行：非注释行且含 process.env.<flag>（逐字复用门禁 lineOf）
const prodHits = (flag) => prodSrc.split('\n').filter((line) =>
  line.includes(`process.env.${flag}`) && !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*')
).map((line) => line.trim());

// tools/ 残留：只认「默认名」与「env 透传」两类形态；用法行/注释不算（逐字复用门禁）
const retiredFlags = entries.filter(([, e]) => e.status === 'retired' && e.flag).map(([, e]) => e.flag);
const toolsResidual = Object.fromEntries(retiredFlags.map((f) => [f, []]));
try {
  for (const f of jsFiles(join(REPO, 'tools'))) {
    if (f.endsWith('check_experiments.mjs') || f.endsWith('generate_retirement_candidates.mjs')) continue;
    for (const line of readFileSync(f, 'utf8').split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('//') || t.startsWith('*')) continue;
      for (const flag of retiredFlags) {
        if (!t.includes(flag)) continue;
        const isDefault = /arg\(\s*['"]flag['"][^)]*['"]GD_/.test(t) || /=\s*['"]GD_/.test(t) && /flag/i.test(t);
        const isPassthrough = /GD_\w+\s*=\s*\$\{[^}]*process\.env\./.test(t);
        if (isDefault || isPassthrough) toolsResidual[flag].push(`${relative(REPO, f)}: ${t}`);
      }
    }
  }
} catch (e) { die(`tools/ 残留扫描失败：${e.message}`); }

// ---- 4. 分类：候选 / 待确认候选 / 数据缺口 ----
const candidates = [];
const pending = [];
const dataGaps = [];
for (const [id, e] of entries) {
  if (e.status === 'retired') {
    const reportOk = e.report && existsSync(join(REPO, e.report));
    if (!e.evidence || !reportOk) {
      dataGaps.push({ id, flag: e.flag || null, missing: [!e.evidence && 'evidence', !reportOk && 'report'].filter(Boolean) });
      continue;
    }
    const owner = e.owner || null;
    const inContract = !!(owner && contractFiles[owner]);
    candidates.push({
      id, flag: e.flag, owner, status: e.status,
      conclusion: e.conclusion || null, report: e.report,
      ownerInContract: inContract,
      contractSha256: inContract ? contractFiles[owner].sha256 : null,
      productionBranchHits: prodHits(e.flag),
      toolsResidual: toolsResidual[e.flag] || [],
      // 不自动改哈希、不自动 commit；只提示人工确认后的完成条件
      completionGate: inContract
        ? 'owner 在 L0_CONTRACT 20 文件内：删生产分支后必须更新该 SHA-256 并令 check_contract.mjs 20/20 通过，才算退役完成；不自动改哈希、不自动 commit（受保护文件改动走总控声明+确认）'
        : 'owner 不在 L0_CONTRACT 覆盖内：删生产分支后仍需人工确认并核对四门禁；不自动退役、不自动 commit',
    });
  } else if (e.status === 'active') {
    // 结论已落纸（conclusion 非空）且 report 文件存在 → 待确认候选，明确「不自动退役」
    const conclusionOk = typeof e.conclusion === 'string' && e.conclusion.trim() !== '';
    const reportOk = e.report && existsSync(join(REPO, e.report));
    if (conclusionOk && reportOk) {
      pending.push({
        id, flag: e.flag, owner: e.owner || null, status: e.status,
        conclusion: e.conclusion, report: e.report,
        pendingNotice: '待确认候选（不自动退役）：仅提示人工确认，生成器不改代码、不改 status、不生成 commit',
        ownerInContract: !!(e.owner && contractFiles[e.owner]),
      });
    }
  }
}

// ---- 5. 自检：候选集合须与账本 status=retired 集合逐条对应（无漏报/无误报 active） ----
const retiredIds = entries.filter(([, e]) => e.status === 'retired').map(([id]) => id);
const candidateIds = candidates.map((c) => c.id);
const missing = retiredIds.filter((id) => !candidateIds.includes(id));
const extra = candidateIds.filter((id) => !retiredIds.includes(id));
const pendingOverlap = pending.filter((p) => candidateIds.includes(p.id));
if (missing.length || extra.length || pendingOverlap.length) {
  die(`候选集合自检失败：漏报=${JSON.stringify(missing)} 误报=${JSON.stringify(extra)} 待确认重叠=${JSON.stringify(pendingOverlap.map((p) => p.id))}`);
}
// 门禁已保证 retired 无生产分支；此处再核对一遍，防止判据漂移
const dirty = candidates.filter((c) => c.productionBranchHits.length || c.toolsResidual.length);
if (dirty.length) die(`候选与 --strict 门禁结论不一致（判据漂移）：${JSON.stringify(dirty.map((c) => c.id))}`);

// ---- 6. 输出 ----
const result = {
  ok: true,
  schema: 'retirement-candidates/v1',
  sourceLedger: relative(REPO, LEDGER_PATH),
  gate: { command: 'node tools/check_experiments.mjs --strict --json', exit: gateRun.status, ok: gate.ok, count: gate.count },
  contract: { path: 'games/guandan/L0_CONTRACT.json', protectedFiles: Object.keys(contractFiles).length },
  ledgerSummary: { total: entries.length, retired: retiredIds.length, active: entries.filter(([, e]) => e.status === 'active').length },
  candidates,
  pendingCandidates: pending,
  dataGaps,
  noAutoMessage: '本清单仅供人工确认：生成器不改生产代码、不改 status、不改契约哈希、不生成 commit。',
};

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`# 退役候选清单（${candidates.length} 条，源自 ${result.sourceLedger}）`);
  console.log(`前置门禁：${result.gate.command} → exit ${result.gate.exit} / ok=${result.gate.ok}`);
  console.log('| id | flag | owner | 生产分支命中 | tools/ 残留 | owner 在契约 20 文件内 | 结论 |');
  console.log('|---|---|---|---|---|---|---|');
  for (const c of candidates) {
    console.log(`| ${c.id} | \`${c.flag}\` | ${c.owner || '—'} | ${c.productionBranchHits.length ? c.productionBranchHits.join('；') : '0'} | ${c.toolsResidual.length ? c.toolsResidual.join('；') : '0'} | ${c.ownerInContract ? '是（' + c.contractSha256.slice(0, 12) + '…）' : '否'} | ${c.conclusion || '—'} |`);
  }
  console.log('');
  for (const c of candidates) console.log(`- [${c.id}] ${c.completionGate}`);
  console.log(`\n## 待确认候选（${pending.length} 条，不自动退役）`);
  if (!pending.length) console.log('（无：当前账本 active 条目均无「结论已落纸 + report 存在」组合）');
  for (const p of pending) console.log(`- ${p.id}（${p.flag}）：${p.pendingNotice} 结论=${p.conclusion}；报告=${p.report}`);
  if (dataGaps.length) {
    console.log(`\n## 数据缺口（${dataGaps.length} 条）`);
    for (const d of dataGaps) console.log(`- ${d.id}：缺 ${d.missing.join('、')}`);
  }
  console.log(`\n${result.noAutoMessage}`);
}
process.exit(0);
