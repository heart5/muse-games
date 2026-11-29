// 档位对战：让两档 AI 坐对面，跑 N 局，统计胜率与名次
// node tools/tier_tournament.mjs [gamesPerPair] [seedBase]
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/ai.js';

const N = Number(process.argv[2] || 40);
const BASE = Number(process.argv[3] || 90000);

function runGame(seed, tiers) {
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: `S${s}`, isAI: true, tier: tiers[s] }));
  const g = createGame({ seed, level: '2', dealerSeat: 0, players });
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < 800) {
    const seat = g.currentSeat;
    const mv = decide(g, seat, tiers[seat]);
    const cards = mv.action === 'pass' ? null : mv.cards;
    const r = play(g, seat, cards, mv.action === 'pass' ? 'pass' : 'play');
    if (!r.ok) return { err: `${seed} s${seat} ${mv.action}: ${r.error}` };
    steps++;
    if (r.finished) break;
  }
  return { g };
}

// 每对档位：A 坐 0/2，B 坐 1/3，各跑 N 局（同 seed 双跑换边）
const pairs = [];
for (let a = 1; a <= 5; a++) for (let b = a + 1; b <= 5; b++) pairs.push([a, b]);
const rows = [];
for (const [A, B] of pairs) {
  let aWin = 0, bWin = 0, err = 0, upSumA = 0, dflt = 0;
  for (let i = 0; i < N; i++) {
    for (const swap of [false, true]) {
      const tiers = swap ? [B, A, B, A] : [A, B, A, B];
      const r = runGame(BASE + i, tiers);
      if (!r || r.err) { err++; continue; }
      const w = r.g.result?.winnerSeat;
      const up = r.g.result?.up || 0;
      const aIsWinner = (w === 0 || w === 2) !== swap; // swap 后 A 在 1/3
      if (aIsWinner) { aWin++; upSumA += up; } else bWin++;
      if (up === 0) dflt++;
    }
  }
  rows.push({ A, B, games: aWin + bWin, aWin, bWin, aRate: +(100 * aWin / Math.max(1, aWin + bWin)).toFixed(1), upAvgA: +(upSumA / Math.max(1, aWin)).toFixed(2), err });
}
console.log('A vs B  (A坐0/2，各局换边，每局=一手牌)');
for (const r of rows) console.log(`tier${r.A} vs tier${r.B}: ${r.aWin}-${r.bWin}  A胜率 ${r.aRate}%  A赢时均升 ${r.upAvgA}  err ${r.err}`);
