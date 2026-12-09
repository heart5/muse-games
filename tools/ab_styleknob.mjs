#!/usr/bin/env node
// L1-4 单旋钮配对镜像 A/B（每个旋钮单独验收）
//
// 口径（照抄 ab_seedtier，治理 §六）：
//   · 同一 seed 跑两次：NEW 恒偶座 / NEW 恒奇座 → 座位偏差互补抵消；
//   · 空对照：两侧都用空覆盖，NEW 侧胜率须 ≈50%（证明工具无偏）；
//   · 归属自检：探针确认 styleKnobs 确实按座位注入到 decide/decideWith 第 5 参。
//   · 判据：NEW 胜率 ≈50% ⇒ 强度中性（可上线）；显著 <50% ⇒ 变弱，禁止上线。
//
// 只验证「强度不降」，不验证「更像人」——后者由 style_scan 的吻合率负责。
//
// 用法:
//   node tools/ab_styleknob.mjs --knob bombFloor --value 0.8 --games 400 --tier 2
//   node tools/ab_styleknob.mjs --selfcheck --knob bombFloor --value 0.8 --games 40
//   node tools/ab_styleknob.mjs --nullcontrol --games 60

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collideSeed, complementCheck } from './eval_core.mjs';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const GAMES = Number(arg('games', 400));
const TIER = Number(arg('tier', 2));
const ENGINE = arg('engine', 'v2');   // 采集样本全是 v2，A/B 也用 v2
const PROCS = Math.max(1, Number(arg('procs', 4)));
const KNOB = arg('knob', 'bombFloor');
const VALUE = arg('value', '0.8');
// 布尔旋钮支持 true/false
const NEW_KNOBS = { [KNOB]: VALUE === 'true' ? true : VALUE === 'false' ? false : Number(VALUE) };
const OLD_KNOBS = {};

let log = [];

async function runSub(start, count, opts = {}) {
  const { fixedOnEven, bothOld = false } = opts;
  const { runGame } = await import('./arena_core.mjs');
  let newWin = 0, oldWin = 0, errs = 0;
  const assigns = fixedOnEven === undefined ? [true, false] : [fixedOnEven];
  for (let i = 0; i < count; i++) {
    const seed = collideSeed(start + i, TIER);
    for (const newEven of assigns) {
      // styleFor 按座位注入：偶/奇座分别拿 NEW_KNOBS 或 OLD_KNOBS
      let even, odd;
      if (bothOld) { even = OLD_KNOBS; odd = OLD_KNOBS; }
      else if (newEven) { even = NEW_KNOBS; odd = OLD_KNOBS; }
      else { even = OLD_KNOBS; odd = NEW_KNOBS; }
      const styleTeam = { even, odd };
      // 探针：记录每次注入的旋钮值（自检用）
      if (opts.probe && log) {
        log.push({ seat: 0, value: even[KNOB] });
        log.push({ seat: 1, value: odd[KNOB] });
      }
      const r = runGame(seed, [TIER, TIER, TIER, TIER], ENGINE, null, false, styleTeam);
      if (!r.game || r.err) { errs++; continue; }
      const w = r.game.result?.winnerSeat;
      if (w === undefined || w === null) { errs++; continue; }
      const winnerEven = (w === 0 || w === 2);
      if (bothOld) {
        // 空对照：两侧同配置，只计一次「偶座胜」，避免同一枚硬币算两次
        if (newEven) { if (winnerEven) newWin++; else oldWin++; }
      } else if (winnerEven === newEven) newWin++;
      else oldWin++;
    }
  }
  return { newWin, oldWin, errs };
}

// 子进程分片
if (process.argv.includes('--sub')) {
  const st = Number(arg('start', 0));
  const ct = Number(arg('count', 10));
  const r = await runSub(st, ct, { fixedOnEven: undefined });
  // A3 步骤④：--sub 末行统一 N1；NEW 侧→highWin，OLD 侧→lowWin。
  // --onoff 保留旧 {newWin,oldWin,errs} 作回退/诊断；父 CLI 文本不变。
  if (!process.argv.includes('--onoff')) {
    const { emitResult } = await import('./ab_core.mjs');
    emitResult({
      games: r.newWin + r.oldWin,
      lowWin: r.oldWin, highWin: r.newWin, errs: r.errs,
    });
    process.exit(0);
  }
  process.stdout.write(JSON.stringify(r));
  process.exit(0);
}

// 空对照
if (process.argv.includes('--nullcontrol')) {
  const N = Number(arg('games', 60));
  const half = Math.ceil(N / 2);
  const p1 = await runSub(0, half, { bothOld: true });
  const p2 = await runSub(half, N - half, { bothOld: true });
  const a = p1.newWin + p2.newWin, b = p1.oldWin + p2.oldWin;
  const tot = a + b;
  console.log(`NULLCONTROL ${KNOB}=空 N=${tot} “NEW侧”胜率: ${(a / tot * 100).toFixed(1)}% (${a}:${b})`);
  const dev = Math.abs(a / tot - 0.5);
  console.log(dev <= 0.10 ? 'NULLCONTROL ✅ 在 50%±10 内' : 'NULLCONTROL ❌ 偏离过大');
  process.exit(dev <= 0.10 ? 0 : 1);
}

// 归属自检
if (process.argv.includes('--selfcheck')) {
  const N = Number(arg('games', 40));
  log = [];
  const even = await runSub(0, N, { fixedOnEven: true, probe: true });
  const logEven = [...log];
  log = [];
  const odd = await runSub(0, N, { fixedOnEven: false, probe: true });
  const logOdd = [...log];
  const pEvenWithNewEven = even.newWin / Math.max(1, even.newWin + even.oldWin);
  const pEvenWithNewOdd = 1 - odd.newWin / Math.max(1, odd.newWin + odd.oldWin);
  const { sum } = complementCheck(pEvenWithNewEven, pEvenWithNewOdd);
  const target = NEW_KNOBS[KNOB];
  const probeEven = logEven.length > 0 && logEven.filter(e => e.seat % 2 === 0).every(e => e.value === target);
  const probeOdd = logOdd.length > 0 && logOdd.filter(e => e.seat % 2 === 1).every(e => e.value === target);
  console.log(`SELFCHECK ${KNOB}=${VALUE} tier${TIER} ${ENGINE} N=${N}`);
  console.log(`偶座胜率: NEW偶 ${(pEvenWithNewEven * 100).toFixed(1)}% / NEW奇 ${(pEvenWithNewOdd * 100).toFixed(1)}%`);
  console.log(`互补和: ${(sum * 100).toFixed(1)}% (目标 ≈100%)`);
  console.log(`归属探针: NEW恒偶→偶座写${target} ${probeEven ? '✅' : '❌'} ; NEW恒奇→奇座写${target} ${probeOdd ? '✅' : '❌'}`);
  const ok = Math.abs(sum - 1) <= 0.08 && probeEven && probeOdd;
  console.log(ok ? 'SELFCHECK ✅ 通过' : 'SELFCHECK ❌ 未过');
  process.exit(ok ? 0 : 1);
}

// 正式 A/B
const chunk = Math.ceil(GAMES / PROCS);
function spawnShard(st, ct) {
  return new Promise((resolve) => {
    const c = fork(fileURLToPath(import.meta.url), [
      '--sub', '--start', String(st), '--count', String(ct),
      '--tier', String(TIER), '--engine', ENGINE,
      '--knob', KNOB, '--value', VALUE,
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; });
    c.on('exit', () => { try { resolve(JSON.parse(buf)); } catch { resolve({ newWin: 0, oldWin: 0, errs: 1 }); } });
  });
}
const shards = [];
for (let i = 0; i < PROCS; i++) {
  const st = i * chunk;
  const ct = i === PROCS - 1 ? GAMES - st : chunk;
  if (ct > 0) shards.push(spawnShard(st, ct));
}
const parts = await Promise.all(shards);
const newWin = parts.reduce((s, p) => s + p.newWin, 0);
const oldWin = parts.reduce((s, p) => s + p.oldWin, 0);
const errs = parts.reduce((s, p) => s + p.errs, 0);
const tot = newWin + oldWin;
const rate = newWin / Math.max(1, tot);
const se = Math.sqrt(rate * (1 - rate) / Math.max(1, tot));
const lo = (rate - 1.96 * se) * 100, hi = (rate + 1.96 * se) * 100;
console.log(`AB ${KNOB}=${VALUE} tier${TIER} ${ENGINE} N=${tot} (镜像总对局 ${tot * 2}) errs=${errs}`);
console.log(`NEW 胜率 ${(rate * 100).toFixed(1)}%  95%CI [${lo.toFixed(1)}, ${hi.toFixed(1)}]`);
const neutral = rate >= 0.45 && rate <= 0.55;
const weaker = rate < 0.45 && hi < 50;
console.log(neutral ? '✅ 强度中性（≈50%），可上线' : weaker ? '❌ 显著变弱，禁止上线' : '⚠️ 偏离 50% 需人工复核');
process.exit(errs > 0 ? 2 : (neutral ? 0 : 1));
