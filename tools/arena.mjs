// AI 对战台：模式 ladder（新档位阶梯）| legacy（新 vs 旧同档）
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide as decideNew } from '../games/guandan/ai.js';
import { decide as decideOld } from './legacy/ai_legacy.js';

const mode = process.argv[2] || 'ladder';
const N = Number(process.argv[3] || 40);
const BASE = 500000;

function runGame(seed, fns, tiers) {
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: `S${s}`, isAI: true }));
  const g = createGame({ seed, level: '2', dealerSeat: 0, players });
  let steps = 0, log = [];
  while (g.phase === PHASE.PLAYING && steps < 800) {
    const seat = g.currentSeat;
    const mv = fns[seat](g, seat, tiers[seat]);
    const before = g.hands.map((h) => h.length);
    const r = play(g, seat, mv.action === 'pass' ? null : mv.cards, mv.action === 'pass' ? 'pass' : 'play');
    if (!r.ok) return { err: `${r.error} seed${seed} seat${seat}` };
    log.push({ seat, action: mv.action, cards: mv.cards?.length || 0, before });
    steps++;
    if (r.finished) break;
  }
  return { g, log };
}

function match(A, B, n) {
  // A 坐 0/2，B 坐 1/3；同一 seed 换边再打一次
  let aWin = 0, bWin = 0, err = 0;
  for (let i = 0; i < n; i++) {
    for (const swap of [false, true]) {
      const fns = swap ? [B.fn, A.fn, B.fn, A.fn] : [A.fn, B.fn, A.fn, B.fn];
      const tiers = swap ? [B.tier, A.tier, B.tier, A.tier] : [A.tier, B.tier, A.tier, B.tier];
      const r = runGame(BASE + i, fns, tiers);
      if (!r || r.err) { err++; continue; }
      const w = r.g.result?.winnerSeat;
      const aWon = (w === 0 || w === 2) !== swap;
      if (aWon) aWin++; else bWin++;
    }
  }
  return { aWin, bWin, err };
}

if (mode === 'ladder') {
  for (const [x, y] of [[1, 2], [2, 3], [3, 4], [4, 5]]) {
    const r = match({ fn: decideNew, tier: x }, { fn: decideNew, tier: y }, N);
    const tot = r.aWin + r.bWin;
    console.log(`新${x}档 vs 新${y}档: ${r.aWin}-${r.bWin}  ${x}档胜率 ${(100 * r.aWin / tot).toFixed(1)}%  err ${r.err}  (${tot}局)`);
  }
} else if (mode === 'legacy') {
  for (const t of [2, 3, 4, 5]) {
    const r = match({ fn: decideNew, tier: t }, { fn: decideOld, tier: t }, N);
    const tot = r.aWin + r.bWin;
    console.log(`新${t}档 vs 旧${t}档: ${r.aWin}-${r.bWin}  新胜率 ${(100 * r.aWin / tot).toFixed(1)}%  err ${r.err}  (${tot}局)`);
  }
}
