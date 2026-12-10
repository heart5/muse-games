// v2 P2 盘中状态信号验证：在 midgame 时点采样态势，验证「当时手数差 → 最终胜负」梯度。
// 与 v2_signal_check（开局牌面 vs 胜负，全零）不同：这里是条件信号——
// 「打到第 k 手时谁领先」是否预测最终赢，这才是 role 层真正要用的信息。
//
// 用法: node tools/v2_midstate_check.mjs [局数，默认200]
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { estimateHands } from '../games/guandan/foundation/enumeration.js';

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

function teamHandsDiff(g) {
  const est = (seats) => seats.reduce((a, s) => a + estimateHands(g.hands[s], g.level), 0);
  return est([1, 3]) - est([0, 2]); // 正 = A 队(0/2) 手数少更顺
}

const N = Number(process.argv[2] || 200);
const SAMPLE_AT = [4, 8, 12]; // 手数时点
const rows = [];
for (let i = 0; i < N; i++) {
  const seed = 5000 + i * 3;
  setRng(seedRng(seed));
  const g = createGame({ seed, level: '2', dealerSeat: 0, players: [0,1,2,3].map((s) => ({ seat: s, isAI: true, tier: 2 })) });
  let steps = 0, sampled = {};
  let bad = false;
  while (g.phase === PHASE.PLAYING && steps < 2000) {
    const seat = g.currentSeat;
    const plays = (g.history || []).filter((h) => h.action === 'play').length;
    if (SAMPLE_AT.includes(plays) && sampled[plays] === undefined) {
      sampled[plays] = teamHandsDiff(g);
    }
    const mv = decide(g, seat, 2);
    const r = play(g, seat, mv.cards, mv.action);
    if (!r.ok) { bad = true; break; }
    steps++;
    if (r.finished) break;
  }
  if (bad) continue;
  const aWin = (g.result.winnerSeat === 0 || g.result.winnerSeat === 2) ? 1 : 0;
  rows.push({ aWin, ...sampled });
}

function analyze(key) {
  const pts = rows.filter((r) => r[key] !== undefined);
  if (pts.length < 30) return console.log(`${key}: 样本不足 (${pts.length})`);
  const n = pts.length;
  const mx = pts.reduce((a, p) => a + p[key], 0) / n;
  const my = pts.reduce((a, p) => a + p.aWin, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const p of pts) { const dx = p[key]-mx, dy = p.aWin-my; sxy += dx*dy; sxx += dx*dx; syy += dy*dy; }
  const r = sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0;
  // 三分位胜率
  const sorted = [...pts].sort((a, b) => a[key] - b[key]);
  const third = Math.floor(n / 3);
  const buckets = [
    { name: '落后档', part: sorted.slice(0, third) },
    { name: '胶着档', part: sorted.slice(third, 2*third) },
    { name: '领先档', part: sorted.slice(2*third) },
  ];
  console.log(`第${key.replace('d',' 手时')} 手数差: r=${r.toFixed(3)} (n=${n})`);
  for (const b of buckets) {
    const lo = b.part[0][key], hi = b.part[b.part.length-1][key];
    const win = b.part.reduce((a, p) => a + p.aWin, 0) / b.part.length * 100;
    console.log(`  ${b.name} [${lo}, ${hi}] → A 队最终胜率 ${win.toFixed(1)}%`);
  }
}

console.log(`有效局数 ${rows.length}`);
for (const k of ['4', '8', '12']) analyze(k);
