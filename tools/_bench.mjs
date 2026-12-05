import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decideWith } from '../games/guandan/engines/index.js';
const t0 = Date.now();
let n = 0;
for (let gi = 0; gi < 3; gi++) {
  const players = [0,1,2,3].map(s => ({ seat: s, userId: null, name: `P${s}`, isAI: true, tier: 4 }));
  const g = createGame({ seed: 2000 + gi, level: '2', dealerSeat: 0, players });
  let gd = 0;
  while (g.phase === PHASE.TRIBUTE && gd++ < 20) {
    const t = g.tributeTask; if (!t) break;
    const h = g.hands[t.from] || []; if (!h.length) break;
    if (!play(g, t.from, [h[h.length-1]], 'play').ok) break;
  }
  let st = 0;
  while (g.phase === PHASE.PLAYING && st++ < 500) {
    const seat = g.currentSeat;
    const mv = decideWith('v1', g, seat, 4);
    if (mv.action === 'play' && mv.cards?.length) { if (!play(g, seat, mv.cards, 'play').ok) break; }
    else if (!play(g, seat, [], 'pass').ok) break;
  }
  n++;
}
const ms = Date.now() - t0;
console.log(`${n} 局 tier4 用时 ${ms}ms → 每局 ${(ms/n).toFixed(0)}ms`);
