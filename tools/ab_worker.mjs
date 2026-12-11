#!/usr/bin/env node
// 集群 A/B worker：由 dsh-cluster 或 ab_collide 自己 fork 拉起一段种子区间。
// 用法: node tools/ab_worker.mjs --start N --count M --tier T --flag NAME --on V [--procs P]
//       node tools/ab_worker.mjs --sub --start N --count M --tier T --flag NAME --on V
// env: GD_* 开关名的值由调用方（dsh-cluster）在命令前缀注入（AB_FLAG）。
// 注意：--flag/AB_FLAG 必填；A4 退役清理后不再有默认开关名，避免裸跑拿死 flag。

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const start = Number(arg('start', 0));
const count = Number(arg('count', 10));
const tier = Number(arg('tier', 4));
// cluster 调度时 flag/on 从 env 传入（本脚本也兼容直接命令行传）；退役开关不得作默认
const flag = arg('flag', process.env.AB_FLAG || '');
const on = arg('on', process.env.AB_ON || '1');
const procs = Math.max(1, Number(arg('procs', 4)));
// 2026-12-11 修复：--engine 此前未解析也未透传，fork ab_collide.mjs 时丢失，
// 导致 ab_collide 回落到默认 'v1'——集群 ab 任务传 --engine v2 全部失效，
// GD_V2_* 开关在 v1 里不读，恒 50%（已实测 GD_V2_COMPO 也 50:50）。
const engine = arg('engine', process.env.AB_ENGINE || 'v1');
if (!flag) {
  console.error('ab_worker: 缺 --flag（或 AB_FLAG）；A4 退役清理后不再有默认开关名');
  process.exit(2);
}

// 子进程模式保留兼容占位：ab_collide.mjs 顶层会跑主逻辑，不能 import，
// 实际分片由主进程 fork ab_collide.mjs --sub（N1 末行）完成。
if (process.argv.includes('--sub')) {
  process.exit(0);
}

// 主进程：fork ab_collide.mjs 的 --sub 模式
const chunk = Math.max(1, Math.ceil(count / procs));
const jobs = [];
for (let i = 0; i < count; i += chunk) {
  jobs.push({ start: start + i, count: Math.min(chunk, count - i) });
}

const results = await Promise.all(jobs.map((j) => new Promise((res) => {
  const c = fork(fileURLToPath(new URL('./ab_collide.mjs', import.meta.url)), [
    '--sub', '--start', String(j.start), '--count', String(j.count),
    '--tier', String(tier), '--flag', flag, '--on', on, '--engine', engine,
  ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
  let buf = '';
  c.stdout.on('data', (d) => { buf += d; });
  c.on('exit', (code) => {
    if (code === 0 && buf) {
      try { res(JSON.parse(buf)); return; } catch { /* fallthrough */ }
    }
    res({ games: 0, lowWin: 0, highWin: 0, errs: j.count });
  });
})));

// A3 步骤③：ab_collide --sub 已默认输出 N1，内核直接透传四字段。
// highWin = ON 侧胜场、lowWin = OFF 侧胜场（保持原有代码方向，与 spec arms.on 对应）。
const total = results.reduce((a, r) => ({
  games: a.games + (r.games || 0),
  lowWin: a.lowWin + (r.lowWin || 0),
  highWin: a.highWin + (r.highWin || 0),
  errs: a.errs + (r.errs || 0),
}), { games: 0, lowWin: 0, highWin: 0, errs: 0 });

process.stdout.write(JSON.stringify({
  games: total.games,
  lowWin: total.lowWin,
  highWin: total.highWin,
  errs: total.errs,
}) + '\n');
