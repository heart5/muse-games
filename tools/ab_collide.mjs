#!/usr/bin/env node
// 同档碰撞：同一档位下，偶数位（0/2）开某规则，奇数位（1/3）关该规则。
// 一局里同时存在「开」和「关」两种策略，能干净隔离单一变量的效果。
//
// 用法: node tools/ab_collide.mjs --games 240 --tier 4 --flag <GD_* 开关名> --on 1
//       [--procs 6] [--engine v1]
// 注意：--flag 必填。退役开关不得作为默认值，避免裸跑时拿死 flag 得出无意义的 50%。

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collideSeed as coreCollideSeed, complementCheck } from './eval_core.mjs';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const GAMES = Number(arg('games', 240));
const TIER = Number(arg('tier', 4));
const FLAG = arg('flag', '');
const ON = arg('on', '1');
const ENGINE = arg('engine', 'v1');
const PROCS = Math.max(1, Number(arg('procs', 4)));
// 贡还链路开关：默认由账本 exp.tributePhase 驱动（不依赖人工传参）；
// --tribute / --no-tribute 仅供诊断显式覆盖。
const TRIBUTE_CLI = process.argv.includes('--tribute') ? true
  : (process.argv.includes('--no-tribute') ? false : null);
function withTributeFrom(exp) {
  return TRIBUTE_CLI !== null ? TRIBUTE_CLI : exp?.tributePhase === true;
}
async function ledgerExp() {
  const { findExperimentByFlag, getExperiment } = await import('./ab_core.mjs');
  const id = findExperimentByFlag(FLAG);
  return id ? getExperiment(id) : null;
}
if (!FLAG && !process.argv.includes('--control')) {
  console.error('ab_collide: 缺 --flag（A4 退役清理后不再有默认开关名，必须显式指定；--control 空对照除外）');
  process.exit(2);
}

// ENGINE-ECHO 回声行（opt-in：调用方传 --echo 才输出，stdout 首行固定）。
// 上层（ab_worker 分片父进程/门禁）比对「请求引擎 vs 实际引擎」——fork 丢参、
// 默认值回落（2026-12-11 事故：--engine 未透传 ⇒ 全部静默跑 v1）在这一行显形。
// opt-in 原因：旧版 ab_worker 父进程按整块 JSON.parse 解析 --sub 输出，
// 无条件回声行会破坏在跑实验；新父进程显式带 --echo 并校验回声，
// 「新父进程 + 旧子进程（缺回声）」按硬失败处理——版本偏斜可检测。
if (process.argv.includes('--echo')) {
  console.log(`ENGINE-ECHO ${ENGINE}`);
}

// B2：自检规格从账本声明读取（样本/阈值/超时）。CLI --games 显式给出时优先。
// 诊断型（minPairs=null / probe=false）不应走到自检分支；这里只提供声明读取能力。
async function selfcheckSpec() {
  const { findExperimentByFlag, getExperiment } = await import('./ab_core.mjs');
  const id = findExperimentByFlag(FLAG);
  const exp = id ? getExperiment(id) : null;
  const sc = exp?.selfcheck || {};
  return {
    exp,
    minPairs: sc.minPairs ?? 80,          // 活跃实验多为 80 对（声明权威，缺省 80 仅为未知 flag 兜底）
    complementBand: sc.complementBand ?? 0.08,
    probe: sc.probe !== false,
    adaptive: sc.adaptive || null,
  };
}

// 偶数位 ON，奇数位显式 '0'（避免「未设置」被当成开启）
const ONV = ON, OFFV = ON === '0' ? '1' : '0';
const TEAM_FLAG = { flag: FLAG, even: ON, odd: OFFV };

// §27 C0 修：旧版用 swap=idx%2 交替归属，但 seed 也随 idx 变，
// 「翻座位」与「换 seed」耦合 → 空对照（flag 无效）实测 54.8% 而非 50%。
// 新版 = 真正配对：同一 seed 跑两次，ON 恒偶 / ON 恒奇各一次。
// flag 无效时两局完全相同 → ON 胜率恰 50%；flag 有效时两组互补。
// fixedOnEven: undefined=成对跑(true+false); true=只跑 ON 恒偶; false=只跑 ON 恒奇
async function runSub(start, count, opts = {}) {
  const { runGame } = await import('./arena_core.mjs');
  const withTribute = opts.withTribute ?? withTributeFrom(await ledgerExp());
  let onWin = 0, offWin = 0, errs = 0;
  const flagLog = [];
  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const seed = coreCollideSeed(idx, TIER);
    const assignments = opts.fixedOnEven === undefined ? [true, false] : [opts.fixedOnEven];
    for (const onEven of assignments) {
      // B2 bothOld：空对照两侧同 OFFV，和 ab_core.runMirrored 同口径（只计偶座胜一次）。
      const flag = opts.bothOld
        ? { flag: FLAG, even: OFFV, odd: OFFV }
        : (onEven ? { flag: FLAG, even: ONV, odd: OFFV } : { flag: FLAG, even: OFFV, odd: ONV });
      if (opts.selfcheck) flag.log = flagLog;
      const r = runGame(seed, [TIER, TIER, TIER, TIER], ENGINE, flag, false, null, null, { withTribute });
      if (!r.game || r.err) { errs++; continue; }
      const w = r.game.result?.winnerSeat;
      if (w === undefined || w === null) { errs++; continue; }
      const evenWon = (w === 0 || w === 2);
      if (opts.bothOld) {
        if (onEven) { if (evenWon) onWin++; else offWin++; }
      } else if (evenWon === onEven) onWin++; else offWin++;
    }
  }
  return { onWin, offWin, errs, flagLog };
}

if (process.argv.includes('--sub')) {
  const st = Number(arg('start', 0));
  const ct = Number(arg('count', 10));
  // A3 步骤②：N=80 双跑逐位一致（见 ../reports/game-experiment-governance.md），默认切到内核 N1。
  // --onoff 保留旧 {onWin,offWin,errs,flagLog} 作回退/诊断；--n1 显式写等价于默认。
  const legacy = process.argv.includes('--onoff') && !process.argv.includes('--n1');
  if (!legacy) {
    const { runMirrored, emitResult, findExperimentByFlag, getExperiment, checkControlRate } = await import('./ab_core.mjs');
    const sid = findExperimentByFlag(FLAG);
    const base = sid ? getExperiment(sid) : null;
    // 不覆写账本声明的 readTiming / pairing：交给 ab_core.assertPairingAllowed 做 H6 防线
    const exp = base
      ? { ...base, flag: FLAG, on: ON, pairing: 'mirror-seed' }
      : { id: FLAG, flag: FLAG, on: ON, pairing: 'mirror-seed', readTiming: 'per-decision' };
    const control = process.argv.includes('--control');
    const r = await runMirrored(exp, {
      start: st, count: ct, tier: TIER, engine: ENGINE,
      onValue: ONV, offValue: OFFV, flagName: FLAG,
      bothOld: control,
      withTribute: withTributeFrom(base),
      probe: process.argv.includes('--selfcheck'),
    });
    if (control) {
      // F6：--control 是独立 50% 门禁，不复用 --selfcheck 的互补/探针逻辑。
      // F11：bothOld 只锚定偶座胜率，需另加 |rate-0.5|<=band 断言。
      const rate = r.games ? r.highWin / r.games : 0;
      const c = checkControlRate(rate, exp);
      console.log(`CONTROL ${FLAG || '(空)'} tier${TIER} N=${r.games} 偶座胜 ${r.highWin}:${r.lowWin} rate=${(rate*100).toFixed(1)}% tol=${c.band}`);
      console.log(c.ok ? 'CONTROL ✅ 空对照 50% 门禁通过' : `CONTROL ❌ ${c.reason}`);
      emitResult({ games: r.games, lowWin: r.lowWin, highWin: r.highWin, errs: r.errs });
      process.exit(c.ok ? 0 : 1);
    }
    emitResult({ games: r.games, lowWin: r.lowWin, highWin: r.highWin, errs: r.errs });
    process.exit(0);
  }
  const r = await runSub(st, ct, { selfcheck: process.argv.includes('--selfcheck'), bothOld: process.argv.includes('--control') });
  process.stdout.write(JSON.stringify(r));
  process.exit(0);
}

// §27 C0 引擎/规则归属自检（铁律 9）：同一批 seed 上强制 ON 恒偶座 vs ON 恒奇座，
// 两组「ON 方胜率」必须互补（和≈100%）。再用 flag 写入探针确认归属真随 fixedOnEven 翻转。
// 空对照（ON==OFF）两侧同配置，抓不到归属翻转失效——所以自检必须用 ON≠OFF 的正式配置。
if (process.argv.includes('--selfcheck')) {
  const spec = await selfcheckSpec();
  // diagnose 型（probe=false / minPairs=null）：跳过归属自检，打印原因（F1）。
  if (!spec.probe || spec.exp?.selfcheck?.minPairs == null) {
    console.log(`SELFCHECK 跳过：${spec.exp?.id || FLAG} 为诊断型（probe=${spec.probe}, minPairs=${spec.exp?.selfcheck?.minPairs ?? 'null'}），无归属自检契约`);
    process.exit(0);
  }
  // CLI 覆盖优先级：--selfcheck-games > --games > 声明 minPairs
  const rawGames = arg('selfcheck-games', arg('games', null));
  const cliGames = rawGames != null ? Number(rawGames) : null;
  const N = cliGames ?? spec.minPairs;   // 声明样本；CLI 显式覆盖
  const even = await runSub(0, N, { fixedOnEven: true, selfcheck: true });
  const odd  = await runSub(0, N, { fixedOnEven: false, selfcheck: true });
  const nE = even.onWin + even.offWin, nO = odd.onWin + odd.offWin;
  const rateEven = nE ? even.onWin / nE : 0;
  const rateOdd  = nO ? odd.onWin / nO  : 0;
  const { selfcheckFromSpec } = await import('./ab_core.mjs');
  // 归属探针判定：必须「有记录」且「全部落在目标座位」。
  // 修过两个坑：
  //   1. 空数组上 .every() 恒为 true —— flagLog 没采集到时探针会假通过；
  //      这里显式要求 count>0，采不到记录就是失败。
  //   2. 下游打印曾误用 sc.probeA / sc.probeB（selfcheckFromSpec 只返回 probeOk），
  //      两处恒为 undefined 显示成 ❌，看起来像工具坏了；
  //      现在把逐侧结论算在这里，打印用这份。
  const probeSide = (log, wantParity) => {
    const recs = (log || []).filter((e) => e.value === ONV);
    if (!recs.length) return { ok: false, count: 0, why: 'flagLog 无 ON 记录（探针未采集）' };
    const bad = recs.filter((e) => e.seat % 2 !== wantParity);
    return { ok: bad.length === 0, count: recs.length, why: bad.length ? `${bad.length} 条 ON 写在错误座位` : '' };
  };
  const probeA = probeSide(even.flagLog, 0);
  const probeB = probeSide(odd.flagLog, 1);
  const sc = selfcheckFromSpec(spec.exp || { selfcheck: {} }, {
    rateA: rateEven, rateB: rateOdd,
    probeA: probeA.ok, probeB: probeB.ok,
    band: spec.complementBand,
  });
  console.log(`SELFCHECK ${FLAG} ON=${ONV} OFF=${OFFV} tier${TIER} N=${N}（声明 minPairs=${spec.minPairs}${cliGames != null ? ', CLI 覆盖' : ''}, band=${sc.band}）`);
  console.log(`ON恒偶座胜率(按ON侧): ${(rateEven*100).toFixed(1)}% (${even.onWin}:${even.offWin})`);
  console.log(`ON恒奇座胜率(按ON侧): ${(rateOdd*100).toFixed(1)}% (${odd.onWin}:${odd.offWin})`);
  console.log(`按ON侧互补和: ${(sc.sum*100).toFixed(1)}%  (目标 ≈100%, tol=${sc.band})`);
  console.log(`归属探针: ON恒偶→偶座写ON ${probeA.ok?'✅':'❌'}(${probeA.count}条${probeA.why?', '+probeA.why:''}) ; ON恒奇→奇座写ON ${probeB.ok?'✅':'❌'}(${probeB.count}条${probeB.why?', '+probeB.why:''})`);
  console.log(sc.ok ? 'SELFCHECK ✅ 通过' : 'SELFCHECK ❌ 未过——先修工具，勿用对局数字');
  process.exit(sc.ok ? 0 : 1);
}

// B2 · --control 空对照（F6：与 --selfcheck 完全独立；F11：另加 50% 锚定）。
// 用 runMirrored 的 bothOld（两侧同 offValue、只计偶座胜一次），再 checkControlRate 锚定 50%。
// 只对 mirror-seed 开放；two-process 无 bothOld 等价物，列为后续项。
if (process.argv.includes('--control')) {
  const spec = await selfcheckSpec();
  if (!spec.exp || spec.exp.pairing !== 'mirror-seed') {
    console.log(`CONTROL 拒绝：${spec.exp?.id || FLAG} pairing=${spec.exp?.pairing || 'unknown'}，--control 仅对 mirror-seed 开放（two-process 后续项）`);
    process.exit(2);
  }
  if (!spec.exp.control) {
    console.log(`CONTROL 拒绝：${spec.exp.id} 声明 control=false（非 50% 门禁实验）`);
    process.exit(2);
  }
  if (!spec.probe || spec.exp.selfcheck?.minPairs == null) {
    console.log(`CONTROL 跳过：${spec.exp.id} 为诊断型，无空对照契约`);
    process.exit(0);
  }
  const rawGames = arg('selfcheck-games', arg('games', null));
  const cliGames = rawGames != null ? Number(rawGames) : null;
  const N = cliGames ?? spec.minPairs;
  const { runMirrored, emitResult, checkControlRate } = await import('./ab_core.mjs');
  const exp = { ...spec.exp, flag: FLAG, on: ON, pairing: 'mirror-seed' };
  const r = await runMirrored(exp, { start: 0, count: N, tier: TIER, engine: ENGINE,
    onValue: ONV, offValue: OFFV, flagName: FLAG, bothOld: true,
    withTribute: withTributeFrom(spec.exp) });
  const rate = r.games ? r.highWin / r.games : 0;
  const c = checkControlRate(rate, exp);
  console.log(`CONTROL ${FLAG} tier${TIER} N=${N}（声明 minPairs=${spec.minPairs}${cliGames != null ? ', CLI 覆盖' : ''}） 偶座胜 ${r.highWin}:${r.lowWin} rate=${(rate*100).toFixed(1)}% tol=${c.band}`);
  console.log(c.ok ? 'CONTROL ✅ 空对照 50% 门禁通过' : `CONTROL ❌ ${c.reason}`);
  emitResult({ games: r.games, lowWin: r.lowWin, highWin: r.highWin, errs: r.errs });
  process.exit(c.ok ? 0 : 1);
}

const chunk = Math.ceil(GAMES / PROCS);
const t0 = Date.now();

function spawnShard(st, ct) {
  return new Promise((resolve) => {
    const c = fork(fileURLToPath(import.meta.url), [
      '--sub', '--start', String(st), '--count', String(ct),
      '--tier', String(TIER), '--flag', FLAG, '--on', ON, '--engine', ENGINE,
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; });
    c.on('exit', (code) => {
      if (code === 0 && buf) {
        // 取最后一个 { 开头行（首行现在是 ENGINE-ECHO 回声行，不能整块 JSON.parse）
        const line = buf.trim().split('\n').filter((l) => l.startsWith('{')).pop();
        if (line) {
          try { resolve(JSON.parse(line)); return; } catch { /* 落到空结果 */ }
        }
      }
      resolve({ onWin: 0, offWin: 0, errs: 0 });
    });
  });
}

const shards = [];
for (let k = 0; k < PROCS; k++) {
  const st = k * chunk;
  const ct = Math.min(chunk, GAMES - st);
  if (ct > 0) shards.push(spawnShard(st, ct));
}

const parts = await Promise.all(shards);
// 修复 2026-12-13：默认 --sub 走 ab_core.runMirrored（N1 口径），emitResult 输出
// {games, lowWin, highWin, errs}；旧聚合读 onWin/offWin 全是 undefined → NaN 局。
// 兼容 --onoff 旧口径：若片段带 onWin/offWin 则按其汇总，否则按 highWin/lowWin。
const legacy = parts.some((p) => p.onWin != null && p.offWin != null);
const onWin = legacy
  ? parts.reduce((a, p) => a + (p.onWin || 0), 0)
  : parts.reduce((a, p) => a + (p.highWin || 0), 0);
const offWin = legacy
  ? parts.reduce((a, p) => a + (p.offWin || 0), 0)
  : parts.reduce((a, p) => a + (p.lowWin || 0), 0);
const errs = parts.reduce((a, p) => a + (p.errs || 0), 0);
const total = legacy ? (onWin + offWin) : parts.reduce((a, p) => a + (p.games || 0), 0);
const rate = total ? (onWin / total * 100) : 0;

console.log(`${FLAG}=${ON} 队 vs 关闭队 | tier${TIER} | ${total} 局 | ${PROCS}进程 | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`开启方胜率: ${rate.toFixed(1)}%  (${onWin}:${offWin})  err=${errs}`);
