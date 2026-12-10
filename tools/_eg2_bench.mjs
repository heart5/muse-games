// 残局求解器 bench：50 个残局局面，对比「求解选择」vs「启发式选择」
// 同时统计残局触发率（正常对局里有多少决策点满足残局前提）。
// 用法: node tools/endgame_bench.mjs
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { solveEndgame2, solveEndgame, EG2_STATS, __resetEG2Stats } from '../games/guandan/foundation/endgame.js';
import { buildDeck } from '../games/guandan/rules.js';

for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;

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

function shuffle(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// 构造残局局面：seed 决定手牌分配，我手 4~8 张，其余各 ≤12
function makeEndgame(seed) {
  const rnd = seedRng(seed);
  const deck = shuffle(buildDeck(), rnd);
  const level = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'][seed % 13];
  const myN = 4 + (seed % 5);                  // 4..8
  const otherN = 4 + ((seed >> 2) % 9);        // 4..12
  let p = 0;
  const hands = [];
  hands.push(deck.slice(p, p + myN)); p += myN;
  hands.push(deck.slice(p, p + otherN)); p += otherN;
  hands.push(deck.slice(p, p + otherN)); p += otherN;
  hands.push(deck.slice(p, p + otherN)); p += otherN;
  return {
    level,
    hands,
    currentSeat: 0,
    lastPlay: null,
    lastPlaySeat: null,
    passCount: 0,
    seatPlays: {},
    responders: new Set(),
    phase: PHASE.PLAYING,
    finished: [],
    finishRank: {},
    history: [],
    seed,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: 3 })),
  };
}

// 从残局局面跑到底，seat0 用指定策略，其余 tier3
function runFrom(base, seat0Solver, seed) {
  setRng(seedRng(seed));   // 两次对比必须用同一随机源，否则结果不可比
  // 深拷贝 game（hands 是对象引用，需复制）
  const g = {
    ...base,
    hands: base.hands.map((h) => h.slice()),
    finishRank: { ...base.finishRank },
    finished: base.finished.slice(),
    seatPlays: {},
    responders: new Set(),
    history: base.history.slice(),
    result: undefined,
  };
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < 100) {
    const seat = g.currentSeat;
    if (!(g.hands[seat] || []).length) break;
    let mv;
    if (seat === 0 && seat0Solver) {
      const eg = solveEndgame2(g, 0, g.level);
      playCalls++;
      if (eg) playTriggered++;
      mv = eg || decide(g, 0, 3);
    } else {
      mv = decide(g, seat, 3);
    }
    const res = play(g, seat, mv.cards, mv.action);
    if (!res.ok) return { err: `${seat} ${mv.action} ${res.error}` };
    steps++;
    if (res.finished) break;
  }
  // 我方（座位0）的最终名次：1/2 为赢，3/4 为输
  const rank = g.finishRank[0];
  return { rank, win: rank === 1 || rank === 2, steps };
}

// ── 1) 触发率统计：正常对局里有多少决策点满足残局前提 ──
function triggerRate() {
  setRng(seedRng(999));
  const game = createGame({ seed: 700000, level: 'Q', dealerSeat: 0,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: 5 })) });
  let decisions = 0, triggered = 0, steps = 0;
  while (game.phase === PHASE.PLAYING && steps < 2000) {
    if (game.phase === PHASE.TRIBUTE) break;
    const seat = game.currentSeat;
    const hand = game.hands[seat] || [];
    if (!hand.length) break;
    decisions++;
    if (hand.length <= 8 && [0, 1, 2, 3].filter((s) => s !== seat).every((s) => (game.hands[s] || []).length <= 12)) {
      triggered++;
    }
    const mv = decide(game, seat, 5);
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) break;
    steps++;
    if (res.finished) break;
  }
  return { decisions, triggered, rate: decisions ? triggered / decisions : 0 };
}

// ── 2) 50 残局对比 + C1 扩版统计 ──
__resetEG2Stats();
const N = 50;
let solverWin = 0, heurWin = 0, errs = 0;
let playCalls = 0, playTriggered = 0;
let maxMs = 0, totalMs = 0, solveCalls = 0;
// C1 扩版：触发率（EG2 / 单方）、与单方解动作一致率、value 差异
let eg1Calls = 0, eg1Solved = 0, bothSolved = 0, agree = 0, valueSum = 0, valueN = 0;
for (let i = 0; i < N; i++) {
  const seed = 800000 + i * 17;
  const base = makeEndgame(seed);

  const t0 = Date.now();
  const eg = solveEndgame2(base, 0, base.level);
  const ms = Date.now() - t0;
  if (eg) { solveCalls++; totalMs += ms; maxMs = Math.max(maxMs, ms); }

  // 单方解（对照）
  eg1Calls++;
  let eg1 = null;
  try { eg1 = solveEndgame(base, 0, base.level); } catch { /* 求解失败 */ }
  if (eg1) eg1Solved++;
  if (eg && eg1) {
    bothSolved++;
    const a = new Set((eg.cards || []).map(c => c.id));
    const b = new Set((eg1.cards || []).map(c => c.id));
    if (a.size === b.size && [...a].every(x => b.has(x))) agree++;
    valueSum += (eg.score - eg1.score); valueN++;
  }

  const a = runFrom(base, true, seed);     // seat0 用求解
  const b = runFrom(base, false, seed);    // seat0 用启发式（同 seed）
  if (a.err || b.err) { errs++; console.log(`局${i} ERR ${a.err || b.err}`); continue; }
  if (a.win) solverWin++;
  if (b.win) heurWin++;
}

const tr = triggerRate();
console.log(`\n=== 残局求解 bench（${N} 局）===`);
console.log(`求解方胜(前2名): ${solverWin}/${N-errs}  启发式胜: ${heurWin}/${N-errs}  差: ${solverWin - heurWin >= 0 ? '+' : ''}${solverWin - heurWin}`);
console.log(`求解触发: ${solveCalls}/${N}  单次最大 ${maxMs}ms  平均 ${solveCalls ? (totalMs/solveCalls).toFixed(1) : 0}ms  (<50ms ${maxMs < 50 ? '✅' : '❌'})`);
console.log(`对局中实际触发: ${playTriggered}/${playCalls} (${playCalls ? (playTriggered/playCalls*100).toFixed(1) : 0}%)`);
console.log(`\n=== C1 扩版：EG2 vs 单方解 ===`);
console.log(`单方解触发: ${eg1Solved}/${eg1Calls} (${eg1Calls ? (eg1Solved/eg1Calls*100).toFixed(1) : 0}%)  EG2触发: ${solveCalls}/${N} (${(solveCalls/N*100).toFixed(1)}%)`);
console.log(`两者都解出: ${bothSolved}  动作一致: ${agree}/${bothSolved} (${bothSolved ? (agree/bothSolved*100).toFixed(1) : 0}%)`);
console.log(`value 差异(EG2.score−单方.score): 平均 ${valueN ? (valueSum/valueN).toFixed(2) : 0}  (n=${valueN})`);
console.log(`EG2_STATS: calls=${EG2_STATS.calls} solved=${EG2_STATS.solved} avgValue=${EG2_STATS.solved ? (EG2_STATS.valueSum/EG2_STATS.solved).toFixed(2) : 0} maxMs=${EG2_STATS.maxMs}`);
console.log(`err: ${errs}`);
console.log(`\n=== 正常对局残局触发率 ===`);
console.log(`决策点 ${tr.decisions}  满足残局前提 ${tr.triggered}  触发率 ${(tr.rate*100).toFixed(1)}%`);
