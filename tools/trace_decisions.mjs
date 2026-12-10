// 方向 4：定位 tier5 输在哪一步。
//
// 方法：跑 tier5 vs tier3 对打，逐步记录：
//   - 每个决策的 source（endgame / finish / block / let-partner / mcts-*）
//   - 决策前后的「势能」：我方两人 vs 对方两人的剩余手牌数差
//   - 找出每局势能由正转负的「转折点」，统计转折点上是谁、什么 source 造成的
//
// 用法: GD_TRACE=1 node tools/trace_decisions.mjs [对局数]
// 输出: 控制台汇总 + data/vnet/trace_decisions.jsonl（每局一行）

import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';

// 关闭时间预算，保证可复现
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

const N = Number(process.argv[2] || 40);
const BASE = 9000;

// 势能：正数=我方（seat 0/2）领先（对方手牌多），负数=落后
function potential(g) {
  const mine = (g.hands[0] || []).length + (g.hands[2] || []).length;
  const theirs = (g.hands[1] || []).length + (g.hands[3] || []).length;
  return theirs - mine;
}

function runGame(seed, t5IsEven) {
  // t5IsEven: tier5 坐 0/2；否则 tier5 坐 1/3
  const tiers = t5IsEven ? [5, 3, 5, 3] : [3, 5, 3, 5];
  setRng(seedRng(seed));
  const g = createGame({
    seed, level: '2', dealerSeat: 0,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: tiers[s] })),
  });
  const trace = [];
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < 2000) {
    const seat = g.currentSeat;
    if (!(g.hands[seat] || []).length) break;
    const before = potential(g);
    const mv = decide(g, seat, tiers[seat]);
    const source = mv.source || (tiers[seat] === 3 ? 'heuristic3' : 'unknown');
    const res = play(g, seat, mv.cards, mv.action);
    if (!res.ok) break;
    const after = potential(g);
    trace.push({
      step: steps, seat, tier: tiers[seat], source,
      action: mv.action, cards: (mv.cards || []).length,
      before, after, delta: after - before,
    });
    steps++;
    if (res.finished) break;
  }
  const winner = g.result?.winnerSeat;
  const t5Won = (winner === 0 || winner === 2) === t5IsEven;
  return { t5Won, trace, winner, steps };
}

const games = [];
let t5wins = 0, total = 0;
for (let i = 0; i < N; i++) {
  for (const swap of [false, true]) {
    const seed = BASE + i * 7;
    const r = runGame(seed, !swap);
    games.push({ seed, swap, t5Won: r.t5Won, winner: r.winner, steps: r.steps, trace: r.trace });
    total++;
    if (r.t5Won) t5wins++;
  }
}

console.log(`对局 ${total} 局，tier5 胜 ${t5wins} (${(100 * t5wins / total).toFixed(1)}%)`);

// ── 统计决策来源：tier5 胜局 vs 负局分别统计 ──
function sourceStats(filter) {
  const m = new Map();
  for (const g of games) {
    if (!filter(g)) continue;
    // 只看 tier5 的决策
    for (const d of g.trace) {
      if (d.tier !== 5) continue;
      const e = m.get(d.source) || { n: 0, deltaSum: 0 };
      e.n++; e.deltaSum += d.delta;
      m.set(d.source, e);
    }
  }
  return [...m.entries()].sort((a, b) => b[1].n - a[1].n);
}
console.log('\n=== tier5 决策来源（胜局）');
for (const [s, e] of sourceStats((g) => g.t5Won)) {
  console.log(`  ${s.padEnd(14)} ${String(e.n).padStart(5)} 次  平均势能变化 ${(e.deltaSum / e.n).toFixed(2)}`);
}
console.log('\n=== tier5 决策来源（负局）');
for (const [s, e] of sourceStats((g) => !g.t5Won)) {
  console.log(`  ${s.padEnd(14)} ${String(e.n).padStart(5)} 次  平均势能变化 ${(e.deltaSum / e.n).toFixed(2)}`);
}

// ── 转折点：势能由 >=0 变 <0 的那一步（从 tier5 视角，potential 正数=领先）──
// 注意：potential 是「对方手牌 - 我方手牌」的合计，正数代表我方领先（对方剩得多）。
// 转折 = before>=0 且 after<0（从领先变落后）
let turnNeg = 0, turnPos = 0;
const turnSources = new Map();
for (const g of games) {
  for (let i = 0; i < g.trace.length; i++) {
    const d = g.trace[i];
    const prev = i > 0 ? g.trace[i - 1].after : 0;
    if (prev >= 0 && d.after < 0) {
      if (d.tier === 5) {
        turnNeg++;
        turnSources.set(d.source, (turnSources.get(d.source) || 0) + 1);
      }
    }
    if (prev < 0 && d.after >= 0 && d.tier === 5) turnPos++;
  }
}
console.log(`\n=== tier5 转折点（领先→落后 ${turnNeg} 次，落后→领先 ${turnPos} 次）`);
for (const [s, n] of [...turnSources.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${s.padEnd(14)} ${n} 次`);
}

// ── 分阶段：开局 / 中局 / 残局的势能变化 ──
function phaseStats(t5Won) {
  const buckets = { open: { n: 0, sum: 0 }, mid: { n: 0, sum: 0 }, end: { n: 0, sum: 0 } };
  for (const g of games) {
    if (g.t5Won !== t5Won) continue;
    for (const d of g.trace) {
      if (d.tier !== 5) continue;
      const h = 27 - Math.floor(d.step / 4); // 粗略手牌估计
      const k = d.before > 20 ? 'open' : d.before > 8 ? 'mid' : 'end';
      buckets[k].n++; buckets[k].sum += d.delta;
    }
  }
  return buckets;
}
for (const won of [true, false]) {
  const b = phaseStats(won);
  console.log(`\n=== tier5 ${won ? '胜局' : '负局'} 分阶段势能变化`);
  for (const k of ['open', 'mid', 'end']) {
    console.log(`  ${k.padEnd(5)} n=${String(b[k].n).padStart(5)}  平均 delta ${b[k].n ? (b[k].sum / b[k].n).toFixed(3) : '-'}`);
  }
}

// 落盘：每局摘要
import { writeFileSync } from 'node:fs';
const out = games.map((g) => ({ seed: g.seed, swap: g.swap, t5Won: g.t5Won, winner: g.winner,
  steps: g.steps, decisionCount: g.trace.length,
  t5Sources: g.trace.filter((d) => d.tier === 5).reduce((m, d) => { m[d.source] = (m[d.source] || 0) + 1; return m; }, {}),
  finalPotential: g.trace.length ? g.trace[g.trace.length - 1].after : 0,
}));
writeFileSync('data/vnet/trace_decisions.jsonl', out.map((o) => JSON.stringify(o)).join('\n') + '\n');
console.log('\n明细 → data/vnet/trace_decisions.jsonl');
