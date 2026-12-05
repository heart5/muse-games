#!/usr/bin/env node
// 同档碰撞：同一档位下，偶数位（0/2）开某规则，奇数位（1/3）关该规则。
// 一局里同时存在「开」和「关」两种策略，能干净隔离单一变量的效果。
//
// 用法: node tools/ab_collide.mjs --games 240 --tier 4 --flag GD_BOMB_TIMING --on 1
//       [--procs 6] [--engine v1]

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { collideSeed as coreCollideSeed, complementCheck } from './eval_core.mjs';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const GAMES = Number(arg('games', 240));
const TIER = Number(arg('tier', 4));
const FLAG = arg('flag', 'GD_BOMB_TIMING');
const ON = arg('on', '1');
const ENGINE = arg('engine', 'v1');
const PROCS = Math.max(1, Number(arg('procs', 4)));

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
  let onWin = 0, offWin = 0, errs = 0;
  const flagLog = [];
  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const seed = coreCollideSeed(idx, TIER);
    const assignments = opts.fixedOnEven === undefined ? [true, false] : [opts.fixedOnEven];
    for (const onEven of assignments) {
      const swap = !onEven;
      const flag = swap
        ? { flag: FLAG, even: OFFV, odd: ONV }
        : { flag: FLAG, even: ONV, odd: OFFV };
      if (opts.selfcheck) flag.log = flagLog;
      const r = runGame(seed, [TIER, TIER, TIER, TIER], ENGINE, flag);
      if (!r.game || r.err) { errs++; continue; }
      const w = r.game.result?.winnerSeat;
      if (w === undefined || w === null) { errs++; continue; }
      const evenWon = (w === 0 || w === 2);
      if (evenWon === onEven) onWin++; else offWin++;
    }
  }
  return { onWin, offWin, errs, flagLog };
}

if (process.argv.includes('--sub')) {
  const st = Number(arg('start', 0));
  const ct = Number(arg('count', 10));
  const r = await runSub(st, ct, { selfcheck: process.argv.includes('--selfcheck') });
  process.stdout.write(JSON.stringify(r));
  process.exit(0);
}

// §27 C0 引擎/规则归属自检（铁律 9）：同一批 seed 上强制 ON 恒偶座 vs ON 恒奇座，
// 两组「ON 方胜率」必须互补（和≈100%）。再用 flag 写入探针确认归属真随 fixedOnEven 翻转。
// 空对照（ON==OFF）两侧同配置，抓不到归属翻转失效——所以自检必须用 ON≠OFF 的正式配置。
if (process.argv.includes('--selfcheck')) {
  const N = Number(arg('games', 40));
  const even = await runSub(0, N, { fixedOnEven: true, selfcheck: true });
  const odd  = await runSub(0, N, { fixedOnEven: false, selfcheck: true });
  // runSub 的 onWin 计的是「ON 所在侧获胜」：
  //   fixedOnEven=true  → ON 在偶座 → onWin = 偶座胜 → rate = P(偶胜|ON偶)
  //   fixedOnEven=false → ON 在奇座 → onWin = 奇座胜 → P(偶胜|ON奇) = 1 - rate
  // 镜像互补判据用「偶座胜率」统一口径：两配置偶座胜率之和应 ≈100%。
  const pEvenWhenOnEven = (even.onWin + even.offWin) ? even.onWin / (even.onWin + even.offWin) : 0;
  const pOddWhenOnOdd   = (odd.onWin + odd.offWin) ? odd.onWin / (odd.onWin + odd.offWin) : 0;
  const rateEven = pEvenWhenOnEven;
  const rateOdd = pOddWhenOnOdd;
  const pEvenWhenOnOdd = 1 - pOddWhenOnOdd;
  const { sum } = complementCheck(rateEven, pEvenWhenOnOdd);
  // 探针：ON 恒偶时只允许偶座写 ONV；ON 恒奇时只允许奇座写 ONV
  const probeEven = (even.flagLog||[]).filter(e => e.value === ONV).every(e => e.seat % 2 === 0);
  const probeOdd  = (odd.flagLog||[]).filter(e => e.value === ONV).every(e => e.seat % 2 === 1);
  console.log(`SELFCHECK ${FLAG} ON=${ONV} OFF=${OFFV} tier${TIER} N=${N}`);
  console.log(`ON恒偶座胜率(按ON侧): ${(rateEven*100).toFixed(1)}% (${even.onWin}:${even.offWin})`);
  console.log(`ON恒奇座胜率(按ON侧): ${(rateOdd*100).toFixed(1)}% (${odd.onWin}:${odd.offWin})`);
  console.log(`偶座胜率: ON偶 ${(rateEven*100).toFixed(1)}% / ON奇 ${(pEvenWhenOnOdd*100).toFixed(1)}%`);
  console.log(`互补和(偶座胜率口径): ${(sum*100).toFixed(1)}%  (目标 ≈100%)`);
  console.log(`归属探针: ON恒偶→偶座写ON ${probeEven?'✅':'❌'} ; ON恒奇→奇座写ON ${probeOdd?'✅':'❌'}`);
  const ok = Math.abs(sum - 1) <= 0.08 && probeEven && probeOdd;
  console.log(ok ? 'SELFCHECK ✅ 通过' : 'SELFCHECK ❌ 未过——先修工具，勿用对局数字');
  process.exit(ok ? 0 : 1);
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
        try { resolve(JSON.parse(buf)); return; } catch { /* 落到空结果 */ }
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
const onWin = parts.reduce((a, p) => a + p.onWin, 0);
const offWin = parts.reduce((a, p) => a + p.offWin, 0);
const errs = parts.reduce((a, p) => a + p.errs, 0);
const total = onWin + offWin;
const rate = total ? (onWin / total * 100) : 0;

console.log(`${FLAG}=${ON} 队 vs 关闭队 | tier${TIER} | ${total} 局 | ${PROCS}进程 | ${((Date.now() - t0) / 1000).toFixed(1)}s`);
console.log(`开启方胜率: ${rate.toFixed(1)}%  (${onWin}:${offWin})  err=${errs}`);
