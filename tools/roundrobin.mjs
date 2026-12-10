// 平衡区组循环赛：每个 seed 跑 5 局，各局轮空一个档位，
// 让 1~5 档在「对手组合」上尽量公平，最后按平均名次排序。
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/engines/v1/decision.js';

const N = Number(process.argv[2] || 30);
const BASE = Number(process.argv[3] || 1300000);
const blocks = [
  [1, 2, 3, 4],
  [2, 3, 4, 5],
  [1, 3, 4, 5],
  [1, 2, 4, 5],
  [1, 2, 3, 5],
];

const agg = {};
for (let t = 1; t <= 5; t++) agg[t] = { games: 0, rankSum: 0, wins: 0, top2: 0 };

let errs = 0;
for (let s = 0; s < N; s++) {
  for (const block of blocks) {
    const players = [0, 1, 2, 3].map((i) => ({ seat: i, name: 'S' + i, isAI: true }));
    const g = createGame({ seed: BASE + s, level: '2', dealerSeat: 0, players });
    // 同一 seed 下用座位轮转，让档位在座位上也公平
    const offset = s % 4;
    const tiers = block.map((_, i) => block[(i + offset) % 4]);
    let steps = 0, bad = null;
    while (g.phase === PHASE.PLAYING && steps < 800) {
      const seat = g.currentSeat;
      const mv = decide(g, seat, tiers[seat]);
      const r = play(g, seat, mv.action === 'pass' ? null : mv.cards, mv.action === 'pass' ? 'pass' : 'play');
      if (!r.ok) { bad = r.error; break; }
      steps++;
      if (r.finished) break;
    }
    if (bad) { errs++; continue; }
    for (let seat = 0; seat < 4; seat++) {
      const t = tiers[seat];
      const rank = g.finishRank[seat];
      if (!rank) continue;
      agg[t].games++;
      agg[t].rankSum += rank;
      if (rank === 1) agg[t].wins++;
      if (rank <= 2) agg[t].top2++;
    }
  }
}

const rows = Object.entries(agg).map(([t, a]) => ({
  tier: Number(t),
  games: a.games,
  avgRank: +(a.rankSum / Math.max(1, a.games)).toFixed(3),
  winRate: +(100 * a.wins / Math.max(1, a.games)).toFixed(1),
  top2Rate: +(100 * a.top2 / Math.max(1, a.games)).toFixed(1),
})).sort((x, y) => x.avgRank - y.avgRank);

console.log(`轮次 ${N} seeds × 5 blocks = ${N * 5} 局，err ${errs}`);
for (const r of rows) {
  console.log(`${r.tier}档: 平均名次 ${r.avgRank}  头游率 ${r.winRate}%  前二率 ${r.top2Rate}%  (${r.games}局)`);
}
