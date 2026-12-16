#!/usr/bin/env node
// MCTS profile 调参扫描（sweep）工具 · 2026-12-16 · 纯新增底盘，不改现有实验逻辑。
//
// 用途：对某个 profile 键扫一批候选值，每个候选与「默认 profile 值」做镜像 A/B，
//       输出 {key,value,rate,ciLow,ciHigh,verdict} JSON 行，供下一轮调参预注册。
//
// 设计铁律：
//   1. 不自己实现 A/B 统计：镜像对局走 ab_core.runMirrored（eval_core 的 collideSeed /
//      aggregate 口径），CI 公式沿用 ab_seedtier.mjs 的 Wald ±1.96√(0.25/N)。
//   2. 默认 profile 值恒为对照组（baseline）：候选写入 ON 臂 flag，OFF 臂不写 env
//      （= 冻结默认 profile），镜像翻转座位，ON 胜率即「候选 vs 默认」的胜率。
//      绝不跳过归属自检 / probe。
//   3. 临时 spec 不落盘：用 ab_core.getExperiment(id, overrides) 在内存派生
//      pairing/readTiming/arms/selfcheck，不碰 dsh.experiments.json 本体。
//   4. 真实大样本不自己跑：--cluster 模式打印/执行 dsh-cluster bin/cluster.mjs --task ab
//      命令；--engine --tier --games 原样透传，主控验收登记后再真跑。
//   5. --dry-run 只解析配置 + 打印每个候选将执行的命令，不产生任何对局。
//   6. profile 只在 MCTS 档（tier4/5）生效：tier<4 恒 50% 空对照，默认 tier=4 且 fail-fast
//      （仅 --no-selfcheck 工具链自检可放行）。
//
// CLI：
//   node tools/profile_sweep.mjs --engine v1|v2 --key payoff.rankFirst|rolloutPolicy|
//        blockOppLeftMax|topK --values 100,60,120 --games 400 --tier 4
//        [--base <baselineLabel>] [--spec <experimentId>] [--cluster]
//        [--out <file>] [--no-selfcheck] [--dry-run]
//
// 登记要求（见 tools/PROFILE_SWEEP.md）：新旗必须先登记 dsh.experiments.json +
// check_experiments.mjs + dsh.cluster.json 透传；profile 注入钩子由主控在引擎/对局层落地。
// 本工具不替主控改这些文件，也不提交。

import { readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, isAbsolute } from 'node:path';
import { spawnSync } from 'node:child_process';
import { getExperiment, findExperimentByFlag } from './ab_core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const CLUSTER_BIN = '/root/workspace/dsh-cluster/bin/cluster.mjs';
const profileEnvFor = (engine) => `GD_MCTS_PROFILE_${engine.toUpperCase()}`;
// 专用 spec 由主控登记后可用 --spec 覆盖；未登记时 tempSpec 走内存回退骨架。
const defaultSpecId = (engine) => `profile-sweep-${engine}`;

// ── 默认 profile（v1/decision.js:20 与 v2/base.js:39 冻结值；本轮两份取值相同）──
// 与 games/guandan/mcts_profile.test.js:36-45 的 BASELINE 口径一致。
export const DEFAULT_MCTS_PROFILE = {
  payoff: Object.freeze({
    rankFirst: 100, rankSecond: 60, rankLose: -60,
    oppFinish: -100, rankStep: 5, handDiffWeight: 0.25,
  }),
  rolloutPolicy: 'tier2',
  blockOppLeftMax: 3,
  topK: 5,
};

const SUPPORTED_KEYS = [
  'payoff.rankFirst', 'payoff.rankSecond', 'payoff.rankLose',
  'payoff.oppFinish', 'payoff.rankStep', 'payoff.handDiffWeight',
  'rolloutPolicy', 'blockOppLeftMax', 'topK',
];
const KNOWN_ROLLOUT_POLICIES = new Set(['tier2', 'tier3', 'greedy', 'heuristic']);

// ── 极简 CLI 解析（不引第三方依赖，与 tools/ 既有风格一致）────────────
function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return def;
  if (i + 1 >= process.argv.length || process.argv[i + 1].startsWith('--')) {
    throw new Error(`--${name} 缺少取值`);
  }
  return process.argv[i + 1];
}
const has = (name) => process.argv.includes(`--${name}`);

function usage() {
  return [
    '用法: node tools/profile_sweep.mjs --engine v1|v2 --key <profile键> --values v1,v2,...',
    '      --games 400 --tier 4 [--base default] [--spec <experimentId>] [--cluster]',
    '      [--out <file>] [--no-selfcheck] [--dry-run]',
    '',
    '支持的 --key: ' + SUPPORTED_KEYS.join(' | '),
    '  payoff.*        数值（如 100,60,120；handDiffWeight 用 0.25,0.5）',
    '  rolloutPolicy   tier2|tier3|greedy|heuristic',
    '  blockOppLeftMax 非负整数（如 2,3,4）',
    '  topK            正整数（如 3,5,7）',
    '',
    '--tier 默认 4：profile 只在 MCTS 档（tier4/5）生效，tier<4 恒 50% 空对照 → fail-fast 拒绝；',
    '  仅 --no-selfcheck 工具链自检模式放行 --tier<4。rankFirst 决策不敏感（不建议做棋力主键），',
    '  敏感键用 topK / rolloutPolicy / blockOppLeftMax。',
    '判据: 正向 rate>=0.53 且 ciLow>0.50；负向 rate<=0.47 且 ciHigh<0.50；否则 inconclusive。',
    '--dry-run 只打印命令不跑；--cluster 用 dsh-cluster --task ab 跑大样本（默认内建镜像 A/B）。',
  ].join('\n');
}

// ── 取值校验：非法值直接 fail-fast，不浪费集群算力 ─────────────────────
function parseValue(key, raw) {
  const s = String(raw).trim();
  if (key === 'rolloutPolicy') {
    if (!KNOWN_ROLLOUT_POLICIES.has(s)) {
      throw new Error(`--values 含非法 rolloutPolicy "${s}"；合法: ${[...KNOWN_ROLLOUT_POLICIES].join(',')}`);
    }
    return s;
  }
  if (key === 'blockOppLeftMax') {
    const n = Number(s);
    if (!Number.isInteger(n) || n < 0) throw new Error(`--values 含非法 blockOppLeftMax "${s}"（需非负整数）`);
    return n;
  }
  if (key === 'topK') {
    const n = Number(s);
    if (!Number.isInteger(n) || n <= 0) throw new Error(`--values 含非法 topK "${s}"（需正整数）`);
    return n;
  }
  // payoff.*：有限数
  const n = Number(s);
  if (s === '' || !Number.isFinite(n)) throw new Error(`--values 含非法数值 "${s}"（key=${key}）`);
  return n;
}

function defaultOf(key) {
  if (key.startsWith('payoff.')) return DEFAULT_MCTS_PROFILE.payoff[key.slice('payoff.'.length)];
  return DEFAULT_MCTS_PROFILE[key];
}

// ── 统计：与 ab_seedtier.mjs:146-150 / dsh.experiments.json:300 同口径 ──
// 不做局部改动统计。rate = ON 方（候选）胜局 / 总有效局；CI 为 Wald 95%。
export function computeResult(key, value, { games, lowWin, highWin, errs }) {
  const total = (games || 0) || ((highWin || 0) + (lowWin || 0));
  const rate = total ? highWin / total : 0;
  const se = total ? Math.sqrt(0.25 / total) : 0;
  const ciLow = rate - 1.96 * se;
  const ciHigh = rate + 1.96 * se;
  let verdict = 'inconclusive';
  if (rate >= 0.53 && ciLow > 0.50) verdict = 'positive';
  else if (rate <= 0.47 && ciHigh < 0.50) verdict = 'negative';
  return {
    key,
    value,
    rate: +rate.toFixed(6),
    ciLow: +ciLow.toFixed(6),
    ciHigh: +ciHigh.toFixed(6),
    verdict,
    games: total,
    highWin: highWin || 0,
    lowWin: lowWin || 0,
    errs: errs || 0,
  };
}

// ── 临时 spec（内存派生，不落盘）────────────────────────────────────────
// 复用 ab_core.getExperiment 的 overrides 能力：pairing/readTiming/arms/selfcheck
// 必须与 mirror-seed 实验一致；归属自检与 probe 不得跳过。
function tempSpec(specId, engine, key) {
  let base = null;
  try {
    base = getExperiment(specId);
  } catch {
    // 主控尚未登记专用 spec 时，回退到仓库里任一 mirror-seed active 实验的骨架，
    // 再用 overrides 覆盖为 sweep 语义（临时对象，不改账本）。
    const reg = JSON.parse(readFileSync(join(ROOT, 'dsh.experiments.json'), 'utf8'));
    const hit = Object.entries(reg.experiments || {}).find(([, e]) =>
      e.pairing === 'mirror-seed' && e.status !== 'retired' && e.engine === engine);
    base = hit ? getExperiment(hit[0]) : null;
  }
  const overrides = {
    id: specId,
    engine,
    pairing: 'mirror-seed',
    readTiming: 'per-decision',
    flag: profileEnvFor(engine),
    on: '__SWEEP_CANDIDATE__',   // 实际值由 profile 注入钩子消费；标记此处记录候选
    arms: { on: 'candidate', off: 'default' },
    // 归属自检 / probe 契约必须保留，band 用账本已有口径（见 selfcheckFromSpec）。
    selfcheck: { ...(base?.selfcheck || {}), probe: true, minPairs: base?.selfcheck?.minPairs ?? 80 },
  };
  return { ...(base || {}), ...overrides, arms: { ...(base?.arms || {}), ...overrides.arms },
    selfcheck: { ...(base?.selfcheck || {}), ...overrides.selfcheck } };
}

// ── 候选 JSON（profile 补丁）：只覆盖被测键，其余落默认 ─────────────────
function candidatePatch(key, value) {
  const patch = {};
  if (key.startsWith('payoff.')) patch.payoff = { [key.slice('payoff.'.length)]: value };
  else patch[key] = value;
  return patch;
}
function setPath(obj, key, value) {
  if (key.startsWith('payoff.')) {
    obj.payoff = { ...(obj.payoff || {}), [key.slice('payoff.'.length)]: value };
  } else {
    obj[key] = value;
  }
  return obj;
}

// ── 命令生成（供 --dry-run 打印 / --cluster 执行）───────────────────────
// ON=候选 profile 覆盖（JSON 串本身作 --on 值）；OFF 臂不传 --off：集群侧由
// ab_worker/ab_collide 按 onValue 推导 offValue='0'（非 JSON → resolveV*Profile 回冻结默认），
// 即 OFF 臂 = 默认 profile（对照组）。baselineLabel 只作登记标签。
//
// 传输：--on 必须传 JSON 串本身（如 --on '{"topK":1}'），不能传 1——arena_core.setFlag
// 逐座位把 process.env[flag] 覆盖成 even/odd 值，resolveV*Profile 对非 JSON 回默认，
// 传 1 会退化成空对照恒 50%（探路报告 §4c）。dsh-cluster 侧已做 shell 单引号转义，
// JSON 口径能安全透传到远端 worker。
function shellArg(s) {
  const str = String(s);
  return /^[A-Za-z0-9_./:=+-]+$/.test(str) ? str : `'${str.replace(/'/g, `'\\''`)}'`;
}
function clusterCommand({ engine, key, value, games, tier, specId, baselineLabel, noSelfcheck, out }) {
  const profileObj = setPath({}, key, value);
  const profileJson = JSON.stringify(profileObj);
  const profileEnv = `GD_MCTS_PROFILE_${engine.toUpperCase()}=${profileJson}`;
  const args = [
    'node', CLUSTER_BIN,
    '--root', ROOT,
    '--task', 'ab',
    '--games', String(games),
    '--tier', String(tier),
    '--engine', engine,
    '--flag', profileEnvFor(engine),
    '--on', profileJson,
    '--spec', specId,
  ];
  if (noSelfcheck) args.push('--no-selfcheck');
  return { env: profileEnv, args, cmd: args.map(shellArg).join(' '), profile: profileObj };
}

// ── 本地内建镜像 A/B（未登记 / 小样本验证用）：直接复用 ab_core.runMirrored ──
// 默认 profile 作 OFF 组，候选作 ON 组；不跳过 probe/selfcheck。
//
// ⚠ 本工具不改引擎源码，而现有引擎只从冻结的 *_MCTS_PROFILE 读 profile、不读
//   GD_MCTS_PROFILE_* env。所以"本地模式"只能在「主控注入钩子已落地」的前提下
//   才是合法 A/B：注入钩子按座位读 flag 值 → 候选 patch 覆盖 ON 侧 profile、
//   OFF 侧 offValue=null（arena_core.setFlag 删除 env → resolveV*Profile 返回冻结默认）。
//   钩子未落地时 runMirrored 的探针虽能记 flag 写入、
//   但 profile 不变 → 空对照恒 50%，此路径仅用于工具链自检/小样本验证，不能出棋力结论。
//   正式 400 对大样本请用 --cluster（同样要求先登记 flag + 注入钩子）。
async function runLocalMirrored(sp, { games, tier, engine, key, value, noSelfcheck }) {
  const { runMirrored, emitResult } = await import('./ab_core.mjs');
  const onValue = JSON.stringify(candidatePatch(key, value));
  // OFF 臂 = 默认 profile = 不写 env（setFlag 对 null 执行 delete process.env[flag]，
  // resolveV*Profile 无 env → 冻结默认同一对象）。不写默认 patch，避免依赖 schema 归一化。
  const offValue = null;
  const result = await runMirrored(sp, {
    start: 0, count: games, tier, engine,
    onValue, offValue,
    flagName: sp.flag,
    probe: !noSelfcheck,
    log: [],
  });
  // N1 末行仍由 ab_core.emitResult 统一输出（诊断不进 N1）。
  emitResult(result);
  return result;
}

// ── 主流程 ───────────────────────────────────────────────────────────────
async function main() {
  if (has('help') || has('h')) { console.log(usage()); return; }
  const engine = arg('engine', null);
  const key = arg('key', null);
  const rawValues = arg('values', null);
  const games = Number(arg('games', '400'));
  const tier = Number(arg('tier', '4'));
  const baselineLabel = arg('base', 'default');
  const specId = arg('spec', defaultSpecId(engine));
  const out = arg('out', null);
  const dryRun = has('dry-run');
  const cluster = has('cluster');
  const noSelfcheck = has('no-selfcheck');

  if (engine !== 'v1' && engine !== 'v2') throw new Error(`--engine 必须 v1 或 v2（收到 ${engine}）`);
  if (!key || !SUPPORTED_KEYS.includes(key)) throw new Error(`--key 不支持 "${key}"。\n` + usage());
  if (!rawValues) throw new Error('--values 必填，逗号分隔候选值');
  if (!Number.isInteger(games) || games <= 0) throw new Error(`--games 必须正整数（收到 ${games}）`);
  if (!Number.isInteger(tier) || tier < 1) throw new Error(`--tier 必须正整数（收到 ${tier}）`);
  // profile 只在 MCTS 档（tier4/5）被消费：decision_base.js CFG 仅 tier4/5 置 mcts:true，
  // tier<4 走启发式路径、resolveV*Profile 从不被调用 → 恒 50% 空对照（探路报告 §4）。
  // 仅 --no-selfcheck 工具链自检模式放行，避免误跑浪费算力。
  if (tier < 4 && !noSelfcheck) {
    throw new Error(`--tier ${tier} 不支持：profile 只在 MCTS 档（tier4/5）生效，`
      + `tier${tier} 恒 50% 空对照。请用 --tier 4（或 5）；仅工具链自检可加 --no-selfcheck 放行。`);
  }
  if (cluster && !existsSync(CLUSTER_BIN)) {
    throw new Error(`未找到 dsh-cluster 调度器：${CLUSTER_BIN}（--cluster 需要它）`);
  }
  const values = rawValues.split(',').map((s) => s.trim()).filter(Boolean).map((s) => parseValue(key, s));
  if (!values.length) throw new Error('--values 解析后为空');

  // 临时 spec（内存，不落盘）：复用 ab_core.getExperiment overrides。
  const sp = tempSpec(specId, engine, key);
  const def = defaultOf(key);
  const baseline = candidatePatch(key, def);

  const preamble = [
    `# profile sweep: engine=${engine} key=${key} base=${baselineLabel}(默认=${JSON.stringify(baseline)})`,
    `# candidates=${values.map(String).join(',')} games=${games} tier=${tier} spec=${specId}`,
    `# 对照组=默认 profile（OFF 臂不写 env=冻结默认）；candidate 为 ON 臂（--on 传候选 JSON 串）；mirror-seed + 归属自检/ probe 强制开启`,
    `# 临时 spec（不落盘）= ${JSON.stringify({ id: sp.id, flag: sp.flag, pairing: sp.pairing,
      readTiming: sp.readTiming, arms: sp.arms, selfcheck: sp.selfcheck })}`,
  ].join('\n');
  console.log(preamble);

  if (dryRun) {
    for (const v of values) {
      const c = clusterCommand({ engine, key, value: v, games, tier, specId, baselineLabel, noSelfcheck, out });
      console.log(`DRY-RUN value=${JSON.stringify(v)}`);
      console.log(`  profile: ${JSON.stringify(c.profile)}`);
      console.log(`  env:     ${c.env}`);
      console.log(`  cmd:     ${c.cmd}`);
      // 同时展示判定预览（无对局，仅 confidence 口径），便于验证门槛解析。
      console.log(`  verdict-rule: rate>=0.53 & ciLow>0.50 => positive; rate<=0.47 & ciHigh<0.50 => negative; else inconclusive`);
    }
    if (out) console.log(`DRY-RUN 汇总文件将写入: ${out}`);
    return;
  }

  // 真实执行：逐候选跑镜像 A/B（默认内建 ab_core 路径，--cluster 走 dsh-cluster）。
  const rows = [];
  for (const v of values) {
    let result;
    if (cluster) {
      const c = clusterCommand({ engine, key, value: v, games, tier, specId, baselineLabel, noSelfcheck, out });
      const [bin, ...args] = c.args;
      console.error(`[sweep] ${key}=${v} → ${c.cmd}`);
      const r = spawnSync(bin, args, {
        cwd: ROOT, encoding: 'utf8',
        env: { ...process.env, [profileEnvFor(engine)]: c.env.split('=').slice(1).join('=') },
      });
      if (r.status !== 0) {
        console.error(r.stderr || r.stdout || 'cluster 失败');
        rows.push({ key, value: v, error: 'cluster failed' });
        continue;
      }
      // 从 cluster 摘要行解析 N1：形如 "开启方胜率: 53.2%  (426:374)  err=0"
      const m = String(r.stdout).match(/(\d+(?:\.\d+)?)%\s*\((\d+):(\d+)\)/);
      if (!m) { rows.push({ key, value: v, error: 'no N1 in cluster output' }); continue; }
      const highWin = Number(m[2]); const lowWin = Number(m[3]);
      result = computeResult(key, v, { games: highWin + lowWin, highWin, lowWin, errs: Number((String(r.stdout).match(/err=(\d+)/) || [])[1] || 0) });
    } else {
      const r = await runLocalMirrored(sp, { games, tier, engine, key, value: v, noSelfcheck });
      result = computeResult(key, v, r);
    }
    const line = JSON.stringify(result);
    console.log(line);
    rows.push(result);
  }
  if (out) {
    const text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    if (existsSync(out)) appendFileSync(out, text); else writeFileSync(out, text);
    console.error(`[sweep] 汇总写入 ${out}`);
  }
}

// 仅当作为 CLI 直接执行时跑主流程；被 import 时只暴露 computeResult / DEFAULT_MCTS_PROFILE
// 供单元校验，不解析 process.argv（避免 import 即因缺参数退出）。
const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((e) => { console.error('profile_sweep: ' + e.message); process.exit(1); });
}
