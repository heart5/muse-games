#!/usr/bin/env node
// 集群节点工作进程：跑一段种子区间（内部多进程并行），输出一行 JSON。
// 由 tools/cluster.mjs 通过 SSH 拉起，不常驻。
//
// 2026-12-04：节点内并行是吞吐的关键——单进程跑 120 局要 10 分钟，
// 本机 4 进程提速 2.9 倍。--procs 控制节点内并发。

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const start = Number(arg('start', 0));
const count = Number(arg('count', 10));
const tiers = arg('tiers', '3,5');
const engine = arg('engine', 'v1');
const procs = Math.max(1, Number(arg('procs', 4)));
const noTimeBudget = !process.argv.includes('--time-budget');  // 默认关时间预算，对齐 tier_arena

// 子进程模式
if (process.argv.includes('--sub')) {
  // 对齐 tier_arena.mjs：把 mctsBudget 强制设大，避免同 seed 因机器负载跑出不同世界数
  if (noTimeBudget) {
    const { CFG } = await import('../games/guandan/engines/v1/decision.js');
    for (const t of [1, 2, 3, 4, 5]) {
      if (CFG[t]) CFG[t].mctsBudget = 1e9;
    }
  }
  const { runRange } = await import('./arena_core.mjs');
  process.stdout.write(JSON.stringify(runRange({ start, count, tiers, engine })));
  process.exit(0);
}

const chunk = Math.max(1, Math.ceil(count / procs));
const jobs = [];
for (let i = 0; i < count; i += chunk) {
  jobs.push({ start: start + i, count: Math.min(chunk, count - i) });
}

const results = await Promise.all(jobs.map((j) => new Promise((res) => {
  const c = fork(fileURLToPath(import.meta.url), [
    '--sub', '--start', String(j.start), '--count', String(j.count),
    '--tiers', tiers, '--engine', engine,
  ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
  let buf = '';
  c.stdout.on('data', (d) => { buf += d; });
  c.on('exit', (code) => {
    if (code === 0 && buf) { try { res(JSON.parse(buf)); return; } catch { /* fallthrough */ } }
    res({ games: 0, lowWin: 0, highWin: 0, errs: 0 });
  });
})));

const total = results.reduce((a, r) => ({
  games: a.games + r.games, lowWin: a.lowWin + r.lowWin,
  highWin: a.highWin + r.highWin, errs: a.errs + r.errs,
}), { games: 0, lowWin: 0, highWin: 0, errs: 0 });

process.stdout.write(JSON.stringify(total) + '\n');
