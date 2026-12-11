// B3 统一 worker：消费 A3 ab_core.mjs，按声明 pairing 选配对策略。
// CLI: --start N --count M --spec <experimentId> [--flag] [--on] [--tier] [--engine] [--control]
// 末行唯一 N1：{ games, lowWin, highWin, errs }（highWin=ON 侧，与 ab_worker/ab_core 同口径）。
// 语义参数（flag/on/tier/engine/pairing/readTiming/arms）来自 dsh.experiments.json；
// CLI 同名参数可显式覆盖，用于老路径逐位比对（实际生效值打印到 stderr，不污染 N1）。
// 禁止：改 arena_core 的 mctsBudget/seed 派生、worker.mjs/par_arena/baseline、生产 games/guandan/*。

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  getExperiment, assertPairingAllowed, emitResult,
  runMirrored, runTwoProcess, runTierPair, checkControlRate,
  selfcheckFromSpec,
} from './ab_core.mjs';

function arg(name, def = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const has = (name) => process.argv.includes(`--${name}`);

async function main() {
  const specId = arg('spec', null);
  if (!specId) {
    console.error('experiment_worker: 缺 --spec <experimentId>');
    process.exit(2);
  }
  let exp;
  try {
    exp = getExperiment(specId);
  } catch (e) {
    console.error(`experiment_worker: ${e.message}`);
    process.exit(2);
  }
  assertPairingAllowed(exp); // H6 防线：mirror-seed + module-load 直接抛错

  const start = Number(arg('start', '0'));
  const count = Number(arg('count', '0'));
  if (!Number.isInteger(start) || !Number.isInteger(count) || count <= 0) {
    console.error(`experiment_worker: --start/--count 非法（start=${start}, count=${count}）`);
    process.exit(2);
  }

  // 语义：声明为准，CLI 显式覆盖（老路径比对需要显式 flag/on/tier/engine）。
  const flag = arg('flag', exp.flag);
  const onValue = arg('on', exp.on ?? '1');
  const offValue = (String(onValue) === '0' ? '1' : '0');
  const tier = Number(arg('tier', exp.tier ?? 4));
  const engine = arg('engine', exp.engine || 'v1');
  const pairing = exp.pairing || 'none';
  const control = has('control');
  const procs = Math.max(1, Number(arg('procs', '1')) || 1);
  const isSub = has('sub');

  // 父进程分片（与 ab_worker 同构）：fork 自己 --sub 跑 [start,count) 的子段，
  // 聚合 N1。保证 400 对耗时与老路径可比（§4.5），且 seed 区间/方向逐位一致。
  // --selfcheck 不走分片：归属自检必须本进程内双跑判定 verdict（分片会把
  // verdict 行当噪声、聚合成 games=0 假失败）。
  if (!isSub && procs > 1 && pairing === 'mirror-seed' && !has('selfcheck')) {
    const chunk = Math.max(1, Math.ceil(count / procs));
    const jobs = [];
    for (let i = 0; i < count; i += chunk) {
      jobs.push({ start: start + i, count: Math.min(chunk, count - i) });
    }
    const parts = await Promise.all(jobs.map((j) => new Promise((res) => {
      const c = fork(fileURLToPath(import.meta.url), [
        '--sub', '--start', String(j.start), '--count', String(j.count),
        '--spec', specId, '--tier', String(tier), '--engine', engine,
        '--flag', String(flag), '--on', onValue, '--procs', '1',
        ...(control ? ['--control', '--sub-control'] : []),
        ...(has('selfcheck') ? ['--selfcheck'] : []),
      ], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
      let buf = '';
      c.stdout.on('data', (d) => { buf += d; });
      c.on('exit', (code) => {
        if (code === 0 && buf) {
          try { res(JSON.parse(buf.trim().split('\n').filter((l) => l.startsWith('{')).pop())); return; } catch { /* fallthrough */ }
        }
        res({ games: 0, lowWin: 0, highWin: 0, errs: j.count });
      });
    })));
    const agg = parts.reduce((a, r) => ({
      games: a.games + (r.games || 0), lowWin: a.lowWin + (r.lowWin || 0),
      highWin: a.highWin + (r.highWin || 0), errs: a.errs + (r.errs || 0),
    }), { games: 0, lowWin: 0, highWin: 0, errs: 0 });
    if (control) {
      const rate = agg.games ? agg.highWin / agg.games : 0;
      const c = checkControlRate(rate, exp);
      console.error(`CONTROL ${flag} N=${agg.games} 偶座胜 ${agg.highWin}:${agg.lowWin} rate=${(rate * 100).toFixed(1)}% tol=${c.band}`);
      console.error(c.ok ? 'CONTROL ✅ 空对照 50% 门禁通过' : `CONTROL ❌ ${c.reason}`);
      emitResult(agg);
      process.exit(c.ok ? 0 : 1);
    }
    emitResult(agg);
    return;
  }

  const params = { start, count, tier, engine, flag, on: onValue, pairing, control, procs, isSub };
  console.error(`experiment_worker spec=${specId} ${JSON.stringify(params)}`);

  // ── 归属自检（端到端同链路，2026-12-11）：双跑固定座位（ON 恒偶 vs ON 恒奇），
  // 互补和 ≈1 + 归属探针判定，verdict 行与退出码透传给集群门禁。
  // 此前 --selfcheck 只把 probe 传进 runMirrored 却不判 verdict——自检"跑了"但
  // 永远通过，与 ab_worker 门禁模式（fork ab_collide 顶层自检）对齐语义。
  if (has('selfcheck')) {
    if (pairing !== 'mirror-seed') {
      console.error(`SELFCHECK 拒绝：pairing=${pairing} 仅 mirror-seed 支持归属自检`);
      process.exit(2);
    }
    const N = count;
    const scBand = exp.selfcheck?.complementBand ?? 0.08;
    const logA = [], logB = [];
    const common = { start: 0, count: N, tier, engine, onValue, offValue, flagName: flag };
    const rA = await runMirrored(exp, { ...common, fixedOnEven: true, probe: true, log: logA });
    const rB = await runMirrored(exp, { ...common, fixedOnEven: false, probe: true, log: logB });
    const rateA = rA.games ? rA.highWin / rA.games : 0;
    const rateB = rB.games ? rB.highWin / rB.games : 0;
    const probeSide = (log, wantParity) => {
      const recs = (log || []).filter((e) => e.value === onValue);
      if (!recs.length) return { ok: false, count: 0, why: 'flagLog 无 ON 记录（探针未采集）' };
      const bad = recs.filter((e) => e.seat % 2 !== wantParity);
      return { ok: bad.length === 0, count: recs.length, why: bad.length ? `${bad.length} 条 ON 写在错误座位` : '' };
    };
    const pA = probeSide(logA, 0), pB = probeSide(logB, 1);
    const sc = selfcheckFromSpec(exp, { rateA, rateB, probeA: pA.ok, probeB: pB.ok, band: scBand });
    console.log(`SELFCHECK ${flag} ON=${onValue} OFF=${offValue} tier${tier} N=${N}（声明 minPairs=${exp.selfcheck?.minPairs ?? 'null'}, band=${sc.band}）`);
    console.log(`ON恒偶座胜率(按ON侧): ${(rateA * 100).toFixed(1)}% (${rA.highWin}:${rA.lowWin})`);
    console.log(`ON恒奇座胜率(按ON侧): ${(rateB * 100).toFixed(1)}% (${rB.highWin}:${rB.lowWin})`);
    console.log(`按ON侧互补和: ${(sc.sum * 100).toFixed(1)}%  (目标 ≈100%, tol=${sc.band})`);
    console.log(`归属探针: ON恒偶→偶座写ON ${pA.ok ? '✅' : '❌'}(${pA.count}条${pA.why ? ', ' + pA.why : ''}) ; ON恒奇→奇座写ON ${pB.ok ? '✅' : '❌'}(${pB.count}条${pB.why ? ', ' + pB.why : ''})`);
    console.log(sc.ok ? 'SELFCHECK ✅ 通过' : 'SELFCHECK ❌ 未过——先修工具，勿用对局数字');
    process.exit(sc.ok ? 0 : 1);
  }

  if (pairing === 'none') {
    console.error(`experiment_worker: ${specId} pairing=none（诊断型），无 A/B 配对可跑`);
    process.exit(2);
  }

  let r;
  if (pairing === 'mirror-seed') {
    r = await runMirrored(exp, {
      start, count, tier, engine,
      onValue, offValue, flagName: flag,
      bothOld: control,
      probe: has('selfcheck'),
    });
    if (control && !has('sub-control')) {
      const rate = r.games ? r.highWin / r.games : 0;
      const c = checkControlRate(rate, exp);
      console.error(`CONTROL ${flag} N=${r.games} 偶座胜 ${r.highWin}:${r.lowWin} rate=${(rate * 100).toFixed(1)}% tol=${c.band}`);
      console.error(c.ok ? 'CONTROL ✅ 空对照 50% 门禁通过' : `CONTROL ❌ ${c.reason}`);
      emitResult({ games: r.games, lowWin: r.lowWin, highWin: r.highWin, errs: r.errs });
      process.exit(c.ok ? 0 : 1);
    }
  } else if (pairing === 'two-process') {
    const armModule = arg('arm-module', null);
    if (!armModule) {
      console.error('experiment_worker: two-process 需 --arm-module <路径>（子进程模块自行读 env）');
      process.exit(2);
    }
    r = await runTwoProcess(exp, {
      armModule, start, count, flag, onValue, offValue, procs: Number(arg('procs', '2')),
      extraArgs: arg('extra-args', '') ? String(arg('extra-args', '')).split(' ') : [],
    });
  } else if (pairing === 'tier-pair') {
    r = await runTierPair(exp, { start, count, tiers: arg('tiers', exp.tiers || '3,5'), engine });
  } else {
    console.error(`experiment_worker: 未知 pairing=${pairing}`);
    process.exit(2);
  }

  emitResult({ games: r.games, lowWin: r.lowWin, highWin: r.highWin, errs: r.errs });
}

main().catch((e) => { console.error(e.message || e); process.exit(1); });
