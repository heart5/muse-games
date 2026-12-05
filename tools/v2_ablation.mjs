#!/usr/bin/env node
// v2 分层消融：每种配置用独立子进程跑（环境变量在模块加载时读取，无法进程内切换）。
//
// 用途：建立 v2 的干净基线，弄清「知识层贡献多少」而不是「v2 整体多强」。
//
// 用法:
//   node tools/v2_ablation.mjs --games 240 [--tier 2] [--opp 3]
//
// 输出各配置对同一对手档位的胜率。

import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const GAMES = Number(arg('games', 240));
const TIER = Number(arg('tier', 2));      // v2 自身档位
const OPP = Number(arg('opp', 3));        // 对手档位（v1）
const PROCS = Number(arg('procs', 4));
const CTRL = process.argv.includes('--ctrl');   // 空对照：两边都跑 v2 全关
const DEALER = Number(arg('dealer', -1));       // -1 = 庄家位随 seed 轮转（对消庄家位不对称）
const SEED0 = Number(arg('seed0', 5000));       // 种子基址，复跑用不同基址验证可复现性

// 消融矩阵：从「全关（=纯 tier2 底座）」到「全开」
const CONFIGS = [
  ...(CTRL ? [{ name: '空对照（v2全关 vs v2全关）', env: { GD_V2_COMPO: '0', GD_V2_ROLE: '0' }, ctrl: true }] : []),
  { name: '全关（纯 tier2）', env: { GD_V2_COMPO: '0', GD_V2_ROLE: '0' } },
  { name: '仅 ROLE', env: { GD_V2_COMPO: '0', GD_V2_ROLE: '1' } },
  { name: '仅 COMPO', env: { GD_V2_COMPO: '1', GD_V2_ROLE: '0' } },
  { name: '全开（P2 现状）', env: { GD_V2_COMPO: '1', GD_V2_ROLE: '1' } },
];

// 子进程：跑一段。
// 2026-12-04 修（配对设计）：同一 seed 跑两遍，v2 一次坐偶数位、一次坐奇数位。
// 两遍面对完全相同的发牌，座位/种子偏差精确对消（奇偶局交替法实测仍有
// seed 奇偶与座位指派的相关偏差，空对照 42.5%，弃用）。
// --ctrl 空对照：两边都跑 v2 全关，验证工具无偏。
// GAMES 计的是对数（总对局数 = GAMES*2）。
async function runShard({ start, count }) {
  const { createGame, play, PHASE } = await import('../games/guandan/game.js');
  const { decideWith } = await import('../games/guandan/engines/index.js');
  let v2Win = 0, v1Win = 0, errs = 0;
  const playOnce = (seed, v2IsEven) => {
    const isV2Seat = (s) => ((s % 2 === 0) === v2IsEven);
    const engineOf = (s) => (CTRL || isV2Seat(s)) ? 'v2' : 'v1';
    const tierOf = (s) => (CTRL || isV2Seat(s)) ? TIER : OPP;
    const g = createGame({ seed, level: '2', dealerSeat: DEALER < 0 ? (seed % 4) : DEALER, players: [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: tierOf(s) })) });
    let steps = 0;
    while (g.phase !== PHASE.FINISHED && steps < 2000) {
      if (g.phase === PHASE.TRIBUTE) {
        const t = g.tributeTask;
        if (!t) return null;
        const hand = g.hands[t.from] || [];
        if (!hand.length) return null;
        const mv = decideWith(engineOf(t.from), g, t.from, tierOf(t.from));
        const res = play(g, t.from, mv.cards, mv.action || 'play');
        if (!res.ok) return null;
        steps++;
        continue;
      }
      const seat = g.currentSeat;
      const mv = decideWith(engineOf(seat), g, seat, tierOf(seat));
      const res = play(g, seat, mv.cards, mv.action);
      if (!res.ok) return null;
      steps++;
      if (res.finished) break;
    }
    const w = g.result?.winnerSeat;
    if (w === undefined || w === null) return null;
    return isV2Seat(w);
  };
  for (let i = 0; i < count; i++) {
    const seed = SEED0 + (start + i) * 11;
    for (const v2IsEven of [true, false]) {
      const r = playOnce(seed, v2IsEven);
      if (r === null) { errs++; continue; }
      if (r) v2Win++; else v1Win++;
    }
  }
  return { v2Win, v1Win, errs };
}

if (process.argv.includes('--sub')) {
  const r = await runShard({ start: Number(arg('start', 0)), count: Number(arg('count', 10)) });
  process.stdout.write(JSON.stringify(r));
  process.exit(0);
}

function spawnShard(cfg, start, count) {
  return new Promise((resolve) => {
    const c = fork(fileURLToPath(import.meta.url), [
      '--sub', '--start', String(start), '--count', String(count),
      '--tier', String(TIER), '--opp', String(OPP),
      '--dealer', String(DEALER), '--seed0', String(SEED0),
      ...(CTRL ? ['--ctrl'] : []),
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'], env: { ...process.env, ...cfg.env } });
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; });
    c.on('exit', (code) => {
      if (code === 0 && buf) { try { resolve(JSON.parse(buf)); return; } catch { /* f */ } }
      resolve({ v2Win: 0, v1Win: 0, errs: 0 });
    });
  });
}

console.log(`v2 分层消融 | v2 档位 ${TIER} vs v1 档位 ${OPP} | ${GAMES} 对（同 seed 正反两局配对）${CTRL ? ' | 空对照模式' : ''}\n`);
console.log('配置                  v2胜率   比分     err');
for (const cfg of CONFIGS) {
  const chunk = Math.ceil(GAMES / PROCS);
  const shards = [];
  for (let k = 0; k < PROCS; k++) {
    const st = k * chunk;
    const ct = Math.min(chunk, GAMES - st);
    if (ct > 0) shards.push(spawnShard(cfg, st, ct));
  }
  const parts = await Promise.all(shards);
  const w2 = parts.reduce((a, p) => a + p.v2Win, 0);
  const w1 = parts.reduce((a, p) => a + p.v1Win, 0);
  const er = parts.reduce((a, p) => a + p.errs, 0);
  const tot = w2 + w1;
  process.stdout.write(`${cfg.name.padEnd(20)} ${(w2 / tot * 100).toFixed(1).padStart(6)}%  ${String(w2).padStart(3)}:${String(w1).padEnd(3)}  ${er}\n`);
}
