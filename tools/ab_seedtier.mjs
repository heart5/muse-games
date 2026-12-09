#!/usr/bin/env node
// L1-4 专用：候选种子档位 A/B（旧=恒 tier3 vs 新=真实档位）
//
// 口径（照抄 ab_collide 的配对镜像，治理 §27 C0 修复后的版本）：
//   · 同一 seed 跑两次，「NEW 恒偶座」与「NEW 恒奇座」各一次 → 座位偏差互补抵消；
//   · 空对照：两组都用旧行为（GD_SEED_TIER=3），NEW 侧胜率必须恰 ≈50%。
//   · 归属自检：flag 探针确认 env 真按座位写入。
//
// 用法: node tools/ab_seedtier.mjs --games 400 --tier 4
//       node tools/ab_seedtier.mjs --selfcheck --games 40

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collideSeed, complementCheck } from './eval_core.mjs';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const GAMES = Number(arg('games', 400));
const TIER = Number(arg('tier', 4));
const ENGINE = arg('engine', 'v1');
const PROCS = Math.max(1, Number(arg('procs', 4)));
const FLAG = 'GD_SEED_TIER';
const NEWV = String(TIER); // 新行为 = 该档真实档位
const OLDV = '3';          // 旧行为 = 恒 tier3

let log = [];

async function runSub(start, count, opts = {}) {
  const { fixedOnEven, bothOld = false } = opts;
  const { runGame } = await import('./arena_core.mjs');
  let newWin = 0, oldWin = 0, errs = 0;
  const assigns = fixedOnEven === undefined ? [true, false] : [fixedOnEven];
  const probeLog = opts.probe ? log : null;
  for (let i = 0; i < count; i++) {
    const seed = collideSeed(start + i, TIER);
    for (const newEven of assigns) {
      // newEven=true  → 偶座（0/2）用新行为，奇座用旧行为
      const teamFlag = bothOld
        ? { flag: FLAG, even: OLDV, odd: OLDV, log: probeLog }
        : newEven
          ? { flag: FLAG, even: NEWV, odd: OLDV, log: probeLog }
          : { flag: FLAG, even: OLDV, odd: NEWV, log: probeLog };
      const r = runGame(seed, [TIER, TIER, TIER, TIER], ENGINE, teamFlag);
      if (!r.game || r.err) { errs++; continue; }
      const w = r.game.result?.winnerSeat;
      if (w === undefined || w === null) { errs++; continue; }
      const winnerEven = (w === 0 || w === 2);
      // 计「新行为所在侧是否获胜」
      // 正式 A/B：计「新行为所在侧是否获胜」（配对下两侧互补）
      // 空对照：两侧配置完全相同，只计一次、且按「偶座胜」统计，避免同一枚硬币算两次
      if (bothOld) {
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
  // A3 步骤④：--sub 末行统一 N1；内部 newWin(NEW/ON 侧)→highWin，oldWin(OLD/OFF 侧)→lowWin。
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

// 空对照：两侧都用旧行为 → 新侧胜率必须 ≈50%（证明工具与配对无偏）
if (process.argv.includes('--nullcontrol')) {
  const N = Number(arg('games', 60));
  let a = 0, b = 0;
  const half = Math.ceil(N / 2);
  const p1 = await runSub(0, half, { bothOld: true });
  const p2 = await runSub(half, N - half, { bothOld: true });
  a = p1.newWin + p2.newWin; b = p1.oldWin + p2.oldWin;
  const tot = a + b;
  console.log(`NULLCONTROL tier${TIER} 两侧同旧行为 N=${tot} “新侧”胜率: ${(a / tot * 100).toFixed(1)}% (${a}:${b})`);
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
  // 两次运行必须各用各的日志：合在一起看会让「奇座也写 NEW」污染 probeEven（本会话踩过）
  const probeEven = logEven.length > 0 && logEven.filter(e => e.value === NEWV).every(e => e.seat % 2 === 0);
  const probeOdd = logOdd.length > 0 && logOdd.filter(e => e.value === NEWV).every(e => e.seat % 2 === 1);
  console.log(`SELFCHECK ${FLAG} NEW=${NEWV} OLD=${OLDV} tier${TIER} N=${N}`);
  console.log(`偶座胜率: NEW偶 ${(pEvenWithNewEven * 100).toFixed(1)}% / NEW奇 ${(pEvenWithNewOdd * 100).toFixed(1)}%`);
  console.log(`互补和: ${(sum * 100).toFixed(1)}% (目标 ≈100%)`);
  console.log(`归属探针: NEW恒偶→偶座写NEW ${probeEven ? '✅' : '❌'} ; NEW恒奇→奇座写NEW ${probeOdd ? '✅' : '❌'}`);
  const ok = Math.abs(sum - 1) <= 0.08 && probeEven && probeOdd;
  console.log(ok ? 'SELFCHECK ✅ 通过' : 'SELFCHECK ❌ 未过');
  process.exit(ok ? 0 : 1);
}

const chunk = Math.ceil(GAMES / PROCS);
function spawnShard(st, ct) {
  return new Promise((resolve) => {
    const c = fork(fileURLToPath(import.meta.url), [
      '--sub', '--start', String(st), '--count', String(ct),
      '--tier', String(TIER), '--engine', ENGINE,
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; });
    c.on('exit', () => {
      try { resolve(JSON.parse(buf)); } catch { resolve({ newWin: 0, oldWin: 0, errs: 1 }); }
    });
  });
}

const t0 = Date.now();
const shards = [];
for (let k = 0; k < PROCS; k++) {
  const st = k * chunk;
  const ct = Math.min(chunk, GAMES - st);
  if (ct > 0) shards.push(spawnShard(st, ct));
}
const parts = await Promise.all(shards);
const agg = parts.reduce((a, p) => ({ newWin: a.newWin + p.newWin, oldWin: a.oldWin + p.oldWin, errs: a.errs + p.errs }), { newWin: 0, oldWin: 0, errs: 0 });
const total = agg.newWin + agg.oldWin;
const rate = total ? agg.newWin / total : 0;
const se = total ? Math.sqrt(0.25 / total) : 0;
console.log(`tier${TIER} 配对镜像 A/B（${total} 局决策对，${agg.errs} 错误）`);
console.log(`新行为(真实档位种子) 胜率: ${(rate * 100).toFixed(1)}%  (${agg.newWin}:${agg.oldWin})`);
console.log(`95% 置信区间: ${((rate - 1.96 * se) * 100).toFixed(1)}% ~ ${((rate + 1.96 * se) * 100).toFixed(1)}%`);
console.log(`用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`);
