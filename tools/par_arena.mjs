#!/usr/bin/env node
// 并行跑分器：把 N 局对局切成 P 份，用子进程并行跑，汇总结果。
// 背景（2026-12-04 实测）：本机 8 核，4 进程并行提速 2.9 倍；
// 单进程跑 120 局要 10+ 分钟，是 P3 A/B 迭代的瓶颈。
//
// 用法:
//   node tools/par_arena.mjs --games 120 --tiers 3,5 [--procs 4] [--engine v1]
//
// 本机快速跑分（无 SSH）；权威口径用 node tools/baseline.mjs。

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import os from 'node:os';

const __dir = dirname(fileURLToPath(import.meta.url));

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const GAMES = Number(arg('games', 120));
const TIERS = arg('tiers', '3,5');
const PROC = Number(arg('procs', Math.max(1, Math.min(6, os.cpus().length - 2))));

// 子进程模式：跑一段种子区间，输出 JSON
if (process.argv.includes('--worker')) {
  const start = Number(arg('start', 0));
  const count = Number(arg('count', 10));
  const { runRange } = await import('./arena_core.mjs');
  const r = runRange({ start, count, tiers: TIERS });
  process.stdout.write(JSON.stringify(r));
  process.exit(0);
}

const { runRange } = await import('./arena_core.mjs');

const chunk = Math.ceil(GAMES / PROC);
const t0 = Date.now();
const results = [];
let launched = 0;
let finished = 0;
let reported = false;

function launch(i) {
  const start = i * chunk;
  const count = Math.min(chunk, GAMES - start);
  if (count <= 0) return;
  launched++;
  const c = fork(fileURLToPath(import.meta.url), [
    '--worker', '--start', String(start), '--count', String(count), '--tiers', TIERS,
  ], { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] });
  let buf = '';
  c.stdout.on('data', (d) => { buf += d; });
  c.on('exit', (code) => {
    if (code === 0 && buf) {
      try { results.push(JSON.parse(buf)); } catch { /* 忽略解析失败的分片 */ }
    }
    finished++;
    if (finished === launched && !reported) {
      reported = true;
      const total = results.reduce((a, r) => a + (r.games || 0), 0);
      const lowWin = results.reduce((a, r) => a + (r.lowWin || 0), 0);
      const highWin = results.reduce((a, r) => a + (r.highWin || 0), 0);
      const errs = results.reduce((a, r) => a + (r.errs || 0), 0);
      const ms = Date.now() - t0;
      const [lo, hi] = TIERS.split(',');
      console.log(`每对 ${total} 局（${PROC} 进程并行，用时 ${(ms / 1000).toFixed(1)}s）`);
      console.log('对局            低档胜率   结果');
      if (total) {
        console.log(`tier${lo} vs tier${hi}    ${(lowWin / total * 100).toFixed(1)}%   ${lowWin}:${highWin}  err=${errs}`);
      }
    }
  });
}

for (let i = 0; i < PROC; i++) launch(i);
