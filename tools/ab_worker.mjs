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

// ── 门禁模式（2026-12-11 端到端同链路）：--selfcheck / --control 不分片，
// fork ab_collide 顶层门禁跑真实归属自检 / 空对照，verdict 行与退出码原样透传。
// 动机：此前集群门禁 spawn ab_collide 直连，与正式跑的 ab_worker 链路不同——
// --engine 丢失事故（bb7c575）正是逃过了这条"不同链路"的门禁。
// 现在集群门禁默认走 task.worker（ab 任务 = 本文件），任何 worker 链路缺陷
// 都会在门禁处显形，正式跑烧算力之前拦住。
const gateMode = process.argv.includes('--selfcheck') ? 'selfcheck'
  : process.argv.includes('--control') ? 'control' : null;

// ENGINE-ECHO 回声校验：fork 每个分片后，第一行必须是 `ENGINE-ECHO <实际引擎>`。
// 与请求引擎不符（丢参/回落默认）→ 立即 kill 全部分片并整体失败，
// 不再静默产出 50% 假结论（2026-12-11 事故的结构性防线）。
function checkEcho(buf, wantEngine, shardDesc) {
  const first = buf.trim().split('\n')[0] || '';
  const m = first.match(/^ENGINE-ECHO (\S+)/);
  if (!m) return `分片 ${shardDesc} 缺 ENGINE-ECHO 回声行（worker 版本过旧或输出被污染）`;
  if (m[1] !== wantEngine) return `分片 ${shardDesc} 引擎回声 ${m[1]} ≠ 请求 ${wantEngine}（fork 丢参/回落默认）`;
  return null;
}

// 子进程模式保留兼容占位：ab_collide.mjs 顶层会跑主逻辑，不能 import，
// 实际分片由主进程 fork ab_collide.mjs --sub（N1 末行）完成。
if (process.argv.includes('--sub')) {
  process.exit(0);
}

// ── 门禁执行块（端到端同链路）：fork ab_collide 顶层（带 --selfcheck / --control），
// verdict 行与退出码原样透传。N = 声明 minPairs（账本权威，无声明兜底 80）；
// CLI --selfcheck-games 显式覆盖。
if (gateMode) {
  // 样本优先级与 ab_collide 顶层一致：--selfcheck-games > --games > 账本声明 minPairs
  const gi = process.argv.indexOf('--selfcheck-games');
  const ggi = process.argv.indexOf('--games');
  const scGamesArg = gi >= 0 ? process.argv[gi + 1] : (ggi >= 0 ? process.argv[ggi + 1] : null);
  const minPairs = scGamesArg != null ? Number(scGamesArg)
    : await (async () => {
      const { findExperimentByFlag, getExperiment } = await import('./ab_core.mjs');
      const sid = findExperimentByFlag(flag);
      const sc = sid ? getExperiment(sid)?.selfcheck : null;
      return sc?.minPairs ?? 80;
    })();
  console.error(`ab_worker gate=${gateMode} flag=${flag} engine=${engine} tier=${tier} N=${minPairs}`);
  const args = ['--games', String(minPairs), '--tier', String(tier),
    '--flag', flag, '--on', on, '--engine', engine, `--${gateMode}`];
  if (scGamesArg != null) args.push('--selfcheck-games', String(scGamesArg));
  const c = fork(fileURLToPath(new URL('./ab_collide.mjs', import.meta.url)),
    args, { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let out = '', err = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  const code = await new Promise((res) => c.on('exit', (cd) => res(cd)));
  if (out) process.stdout.write(out);
  if (err) process.stderr.write(err);
  process.exit(code ?? 1);
}

// 主进程：fork ab_collide.mjs 的 --sub 模式
const chunk = Math.max(1, Math.ceil(count / procs));
const jobs = [];
for (let i = 0; i < count; i += chunk) {
  jobs.push({ start: start + i, count: Math.min(chunk, count - i) });
}

let echoFailed = false;
const results = await Promise.all(jobs.map((j) => new Promise((res) => {
  const c = fork(fileURLToPath(new URL('./ab_collide.mjs', import.meta.url)), [
    '--sub', '--start', String(j.start), '--count', String(j.count),
    '--tier', String(tier), '--flag', flag, '--on', on, '--engine', engine, '--echo',
  ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
  let buf = '';
  c.stdout.on('data', (d) => { buf += d; });
  c.on('exit', (code) => {
    if (code === 0 && buf) {
      // 取最后一个 { 开头行：--sub 子进程带 --echo 时首行是 ENGINE-ECHO 回声行
      const line = buf.trim().split('\n').filter((l) => l.startsWith('{')).pop();
      if (line) {
        const echoErr = checkEcho(buf, engine, `start=${j.start} count=${j.count}`);
        if (echoErr) {
          console.error(`ab_worker: ${echoErr}`);
          echoFailed = true;
          res({ games: 0, lowWin: 0, highWin: 0, errs: j.count });
          return;
        }
        try { res(JSON.parse(line)); return; } catch { /* fallthrough */ }
      }
    }
    res({ games: 0, lowWin: 0, highWin: 0, errs: j.count });
  });
})));

// 回声硬校验：任一分片引擎回声不符（丢参/回落默认）→ 退出码 3 且不输出 N1，
// 调用方按 worker 失败处理，绝不产生 50% 假结论。
if (echoFailed) process.exit(3);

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
