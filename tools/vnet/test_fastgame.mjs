// 等价性校验：fastgame.applyMove 与 game.play 必须产出完全相同的局面与名次
import { createGame, play as gamePlay, PHASE } from '../../games/guandan/game.js';
import { decide } from '../../games/guandan/engines/v1/decision.js';
import { setRng } from '../../games/guandan/foundation/rng.js';
import { applyMove } from './fastgame.mjs';

function seedRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let games = 0, steps = 0, bad = 0;
for (let gi = 0; gi < 40; gi++) {
  const seed = 700000 + gi * 13 + 3300;
  const level = ['2', '5', 'A'][gi % 3];
  const tier = 3;
  const mk = () => createGame({ seed, level, dealerSeat: gi % 4,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier })) });
  const A = mk(), B = mk();
  setRng(seedRng(seed)); let mA = [], s = 0;
  while (A.phase === PHASE.PLAYING && s < 2000) {
    const seat = A.currentSeat;
    if (!(A.hands[seat] || []).length) break;
    const mv = decide(A, seat, tier); mA.push({ seat, mv }); applyMove(A, seat, mv); s++;
    if (A.phase === PHASE.FINISHED) break;
  }
  setRng(seedRng(seed)); let ok = true;
  for (const { seat, mv } of mA) {
    const r = gamePlay(B, seat, mv.action === 'pass' ? null : mv.cards, mv.action);
    if (!r.ok) { ok = false; break; }
  }
  const hA = JSON.stringify(A.hands.map((h) => h.length)), hB = JSON.stringify(B.hands.map((h) => h.length));
  const same = ok && JSON.stringify(A.finishRank) === JSON.stringify(B.finishRank)
    && hA === hB && A.currentSeat === B.currentSeat && A.phase === B.phase;
  if (!same) { bad++; console.log('MISMATCH gi', gi, JSON.stringify(A.finishRank), JSON.stringify(B.finishRank), hA, hB); }
  games++; steps += s;
}
console.log(`fastgame 等价性: ${games} 局 / ${steps} 步, 不一致 ${bad}`);
process.exit(bad ? 1 : 0);
