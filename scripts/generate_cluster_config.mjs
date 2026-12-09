#!/usr/bin/env node
// B1 · 声明驱动配置生成器（业务侧）
//
// 读业务账本 dsh.experiments.json（唯一实验语义权威），交叉比对 dsh-cluster 手写
// tasks.json 白名单，产出薄配置 muse-games/dsh.cluster.json。生成物落业务仓库，
// 不进 dsh-cluster；集群侧只按 schemaVersion 只读这份生成物，不解析账本。
//
// 用法：
//   node scripts/generate_cluster_config.mjs                 # 生成 dsh.cluster.json + F2 diff 报告
//   node scripts/generate_cluster_config.mjs --dry-run       # 只打印 JSON，不写文件
//   node scripts/generate_cluster_config.mjs --cluster-root /path/to/dsh-cluster
//   node scripts/generate_cluster_config.mjs --task-config /path/to/tasks.json
//
// F2 裁决（用户 2026-12-09 已定）：不自动改账本、不删手写白名单；
// envPassthrough = 手写白名单 ∪ 声明 active 实验型 flag（排除 pairing=none 的 7 条诊断型）。
// retired 只进跳过名单，不进 env 白名单。

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = join(SCRIPT_DIR, '..');
const REPORTS = join(REPO, '..', 'reports');

function parseArgs() {
  const o = {};
  for (let i = 2; i < process.argv.length; i++) {
    const a = process.argv[i];
    if (!a.startsWith('--')) continue;
    const k = a.slice(2);
    if (k === 'dry-run') { o[k] = true; continue; }
    o[k] = process.argv[++i];
  }
  return o;
}

const args = parseArgs();
const LEDGER_PATH = args.ledger || join(REPO, 'dsh.experiments.json');
const CLUSTER_ROOT = args['cluster-root'] || '/root/workspace/dsh-cluster';
const TASK_CONFIG_PATH = args['task-config'] || join(CLUSTER_ROOT, 'config/tasks.json');
const OUT_PATH = args.out || join(REPO, 'dsh.cluster.json');
const REPORT_PATH = args.report || join(REPORTS, 'cluster-config-diff.md');
const SCHEMA_VERSION = 1;

function fail(msg) {
  console.error(`生成失败：${msg}`);
  process.exit(1);
}

if (!existsSync(LEDGER_PATH)) fail(`账本不存在：${LEDGER_PATH}`);
if (!existsSync(TASK_CONFIG_PATH)) fail(`手写任务配置不存在：${TASK_CONFIG_PATH}（用 --task-config 指定）`);

let ledger, handTasks;
try {
  ledger = JSON.parse(readFileSync(LEDGER_PATH, 'utf8'));
  handTasks = JSON.parse(readFileSync(TASK_CONFIG_PATH, 'utf8'));
} catch (e) {
  fail(`JSON 解析失败：${e.message}`);
}

if (ledger.schema !== 'guandan-experiments/v1') {
  fail(`账本 schema 不符：期望 guandan-experiments/v1，实际 ${ledger.schema}`);
}
const experiments = ledger.experiments || {};
if (!Object.keys(experiments).length) fail('账本 experiments 为空');

// ---- 分类：active 实验型 / 诊断型 / retired ----
const active = {};        // id → 摘要（env + selfcheck + 两臂/配对，供集群只做展开）
const diagnostic = [];    // pairing=none 或 minPairs=null
const retired = [];       // status=retired，给跳过名单
for (const [id, e] of Object.entries(experiments)) {
  const isDiagnostic = e.pairing === 'none' || e.selfcheck?.minPairs == null;
  if (e.status === 'retired') {
    retired.push({ id, flag: e.flag, report: e.report || null, conclusion: e.conclusion || null });
  } else if (e.status === 'active' && !isDiagnostic) {
    active[id] = {
      flag: e.flag,
      default: e.default,
      on: e.on,
      engine: e.engine,
      readTiming: e.readTiming,
      pairing: e.pairing,
      tier: e.tier ?? null,
      arms: e.arms || null,
      control: !!e.control,
      selfcheck: e.selfcheck || null,
    };
  } else if (isDiagnostic) {
    diagnostic.push({ id, flag: e.flag, status: e.status });
  }
}
const declaredActiveFlags = [...new Set(Object.values(active).map((e) => e.flag))].sort();
const retiredFlags = retired.map((e) => e.flag);

// ---- F2 差异：手写白名单 vs 账本 ----
const ledgerFlags = Object.values(experiments).map((e) => e.flag);
const ledgerSet = new Set(ledgerFlags);
const allWhitelist = new Set();
for (const t of Object.values(handTasks)) {
  for (const f of t.envPassthrough || []) allWhitelist.add(f);
}
const whitelistOnly = [...allWhitelist].filter((f) => !ledgerSet.has(f) && !f.startsWith('AB_') && !f.startsWith('GEN_')).sort();
const ledgerOnly = [...ledgerSet].filter((f) => !allWhitelist.has(f)).sort();
const ledgerOnlyActive = ledgerOnly.filter((f) => declaredActiveFlags.includes(f));
const ledgerOnlyDiagnostic = ledgerOnly.filter((f) =>
  Object.values(experiments).some((e) => e.flag === f && (e.pairing === 'none' || e.selfcheck?.minPairs == null)));
const retiredInWhitelist = {};
for (const [name, t] of Object.entries(handTasks)) {
  const hit = (t.envPassthrough || []).filter((f) => retiredFlags.includes(f));
  if (hit.length) retiredInWhitelist[name] = hit;
}

// ---- 生成 tasks：完整复制手写任务，envPassthrough 取并集（不破坏其它字段）----
const RANGE_RUNNERS = new Set(['ab', 'bench', 'experiment']); // B3：experiment 也吃声明派生 env 并集
const tasks = {};
for (const [name, t] of Object.entries(handTasks)) {
  if (name.startsWith('$')) continue; // 注释键
  const out = JSON.parse(JSON.stringify(t));
  if (RANGE_RUNNERS.has(t.runner)) {
    const base = t.envPassthrough || [];
    out.envPassthrough = [...new Set([...base, ...declaredActiveFlags])].sort();
    // F8：声明派生单文件同步清单（含 ab_core.mjs 等），替换原 10 个硬编码文件名
    out.bundleFiles = [...new Set([
      'tools/worker.mjs', 'tools/arena_core.mjs', 'tools/ab_core.mjs',
      'tools/gen_dataset.mjs', 'tools/eval_core.mjs', 'tools/bc_runtime.mjs',
      'tools/dagger_gen.mjs', 'tools/ab_worker.mjs', 'tools/ab_collide.mjs',
      'tools/ab_styleknob.mjs', 'tools/ab_seedtier.mjs', 'tools/eg_worker.mjs',
      'tools/experiment_worker.mjs', // B3 统一 worker（新增单文件同步）
      'dsh.experiments.json',         // B3：ab_core.loadSpec() 从仓库根读账本，远端必须同步（A3 后老 ab_collide 亦依赖）
      'data/bc_model.json',
      ...(t.bundleFiles || []),
    ])];
  }
  tasks[name] = out;
}

const generated = {
  schemaVersion: SCHEMA_VERSION,
  generatedAt: new Date().toISOString(),
  sourceLedger: 'dsh.experiments.json',
  sourceSchema: ledger.schema,
  generator: 'scripts/generate_cluster_config.mjs',
  $comment: 'B1 生成物：实验语义仍以 dsh.experiments.json 为唯一权威；本文件只做 env/selfcheck/retired 摘要展开，不进集群仓库。schemaVersion 不符请重生成，集群侧 fail-fast 不静默降级。',
  bundle: [],
  bundleFiles: [],
  tasks,
  experiments: {
    active,
    diagnostic,
    retired,
    activeFlags: declaredActiveFlags,
    retiredFlags,
  },
  diff: {
    whitelistOnly,
    ledgerOnly,
    ledgerOnlyActive,
    ledgerOnlyDiagnostic,
    retiredInWhitelist,
  },
};

const json = JSON.stringify(generated, null, 2) + '\n';

if (args['dry-run']) {
  process.stdout.write(json);
} else {
  writeFileSync(OUT_PATH, json, 'utf8');
  console.log(`✓ 已生成 ${OUT_PATH}（schemaVersion ${SCHEMA_VERSION}，active ${Object.keys(active).length} / 诊断 ${diagnostic.length} / retired ${retired.length}）`);

  // F2 diff 报告（人读）
  const md = [
    '# B1 · F2 差异裁决报告（生成物，勿手改）',
    '',
    `生成时间：${generated.generatedAt}　|　账本：${LEDGER_PATH}（${ledger.schema}）　|　手写白名单：${TASK_CONFIG_PATH}`,
    '',
    '> 裁决（用户 2026-12-09 已定）：不自动改账本、不删手写白名单；',
    '> envPassthrough = 手写白名单 ∪ 声明 active 实验型（排除 pairing=none 的 7 条诊断型）；retired 只给跳过名单。',
    '',
    '## 1. 白名单有、账本无（保留手写）',
    '',
    ...(whitelistOnly.length ? whitelistOnly.map((f) => `- \`${f}\``) : ['（无）']),
    '',
    '## 2. 账本有、白名单无（9 个）',
    '',
    `- active 实验型（已并入并集，3 个）：${ledgerOnlyActive.map((f) => `\`${f}\``).join('、') || '（无）'}`,
    `- 诊断型 pairing=none（不并入，6 个）：${ledgerOnlyDiagnostic.map((f) => `\`${f}\``).join('、') || '（无）'}`,
    '',
    '## 3. 手写白名单里的 retired（仅标记，不删除）',
    '',
    ...(Object.entries(retiredInWhitelist).length
      ? Object.entries(retiredInWhitelist).map(([n, fs]) => `- ${n}：${fs.map((f) => `\`${f}\``).join('、')}`)
      : ['（无）']),
    '',
    '> 口径核对：规划文档 §2.5 写「egbench 白名单含 2 个 retired」，实测 egbench 仅 `GD_EG_MAX4` 1 个；',
    '> `GD_BOMB_TIMING`、`GD_ROLLOUT_MULTI` 实际在 **bench** 白名单。本报告以账本与 tasks.json 实测为准。',
    '',
    '## 4. 并集结果（写入生成物 tasks.*.envPassthrough）',
    '',
    ...Object.entries(tasks).filter(([n, t]) => RANGE_RUNNERS.has(t.runner)).map(([n, t]) =>
      `- **${n}**：${t.envPassthrough.map((f) => `\`${f}\``).join('、')}`),
    '',
    '## 5. 跳过名单（retired，不进 env）',
    '',
    ...retired.map((r) => `- \`${r.id}\`（${r.flag}）${r.report ? ` — ${r.report}` : ''}`),
    '',
    '## 6. 诊断型（pairing=none / minPairs=null，不进 env）',
    '',
    ...diagnostic.map((d) => `- \`${d.id}\`（${d.flag}，status=${d.status}）`),
    '',
  ].join('\n');
  writeFileSync(REPORT_PATH, md, 'utf8');
  console.log(`✓ 已生成 ${REPORT_PATH}`);
  console.log(`  白名单独有：${whitelistOnly.join(', ') || '（无）'}`);
  console.log(`  账本独有 active：${ledgerOnlyActive.join(', ') || '（无）'}`);
  console.log(`  账本独有诊断型：${ledgerOnlyDiagnostic.length} 个；retired 跳过：${retired.length} 个`);
}
