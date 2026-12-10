// v2 P2 离线信号验证（v8-B/D 纪律：先验证信号-胜负相关性，再接入决策）。
//
// 验证三个信号（全队视角，teamA=0/2，teamB=1/3）：
//   S1 手数差   openingHandsDiff = estimateHands(B队) - estimateHands(A队)，开局时点
//   S2 散牌差   deadDiff = B队死牌数 - A队死牌数（v2 compo 的核心度量）
//   S3 火力差   powerDiff = B队(炸+王) - A队(炸+王)
//
// 用法: node tools/v2_signal_check.mjs [局数，默认300]
// 判据: |r| < 0.05 ≈ 无信息（v8-B/D 同款门槛），方向反常也要记录。
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { estimateHands, enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { isWild, naturalValue } from '../games/guandan/rules.js';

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

// 死牌：同点数仅 1 张、非王/级牌/2、且没有任何「差 1 张成顺」的窗口含它
function deadSingles(hand, level) {
  const wilds = hand.filter((c) => isWild(c, level)).length;
  const byRank = new Map();
  for (const c of hand) {
    if (c.isJoker || isWild(c, level)) continue;
    const k = String(c.rank);
    byRank.set(k, (byRank.get(k) || 0) + 1);
  }
  const ranksPresent = new Set([...byRank.keys()].filter((k) => byRank.get(k) >= 1));
  let dead = 0;
  for (const [k, n] of byRank) {
    if (n !== 1) continue;
    const v = naturalValue({ rank: k, isJoker: false });
    if (v === 2 || String(k) === String(level)) continue; // 2/级牌能控场
    // 枚举含该点数的 5 连窗口，看最小缺口（缺口 - 可用万能牌 <= 1 视为活牌）
    let live = false;
    for (let lo = 1; lo <= 10; lo++) { // 2..6 ... A..A(A2345 特例，近似用连续窗口)
      const need = [];
      for (let v2 = lo; v2 < lo + 5; v2++) {
        const rk = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'][v2 - 2];
        if (!ranksPresent.has(rk)) need.push(rk);
      }
      if (!need.some((rk) => rk === k)) continue; // 窗口不含该牌
      const deficit = need.length - Math.min(wilds, need.length);
      if (deficit <= 1) { live = true; break; }
    }
    if (!live) dead++;
  }
  return dead;
}

function power(hand) {
  return hand.filter((c) => c.isJoker).length
    + new Set(hand.filter((c) => !c.isJoker && hand.filter((x) => x.rank === c.rank).length >= 4).map((c) => c.rank)).size;
}

function teamSignals(g, seats) {
  const hands = seats.map((s) => g.hands[s]);
  const handsEst = hands.reduce((a, h) => a + estimateHands(h, g.level), 0);
  const dead = hands.reduce((a, h) => a + deadSingles(h, g.level), 0);
  const pw = hands.reduce((a, h) => a + power(h), 0);
  return { handsEst, dead, pw };
}

const N = Number(process.argv[2] || 300);
const rows = [];
for (let i = 0; i < N; i++) {
  const seed = 4000 + i * 3;
  setRng(seedRng(seed));
  const g = createGame({ seed, level: '2', dealerSeat: 0, players: [0,1,2,3].map((s) => ({ seat: s, isAI: true, tier: 2 })) });
  const A = teamSignals(g, [0, 2]);
  const B = teamSignals(g, [1, 3]);
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < 2000) {
    const seat = g.currentSeat;
    const mv = decide(g, seat, 2);
    const r = play(g, seat, mv.cards, mv.action);
    if (!r.ok) { steps = -1; break; }
    steps++;
    if (r.finished) break;
  }
  if (steps < 0) continue;
  const aWin = g.result.winnerSeat === 0 || g.result.winnerSeat === 2;
  rows.push({
    aWin: aWin ? 1 : 0,
    s1: B.handsEst - A.handsEst, // 正 = A队手数少更顺
    s2: B.dead - A.dead,         // 正 = A队死牌更少
    s3: B.pw - A.pw,             // 正 = A队火力更强
    up: g.result.up,
  });
}

function corr(rows, key) {
  const n = rows.length;
  const mx = rows.reduce((a, r) => a + r[key], 0) / n;
  const my = rows.reduce((a, r) => a + r.aWin, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (const r of rows) {
    const dx = r[key] - mx, dy = r.aWin - my;
    sxy += dx * dy; sxx += dx * dx; syy += dy * dy;
  }
  return { r: sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0, mean: mx };
}

function terciles(rows, key) {
  const sorted = [...rows].sort((a, b) => a[key] - b[key]);
  const t = [0, 1].map((k) => {
    const part = sorted.slice(Math.floor(k * sorted.length / 3), Math.floor((k + 1) * sorted.length / 3));
    const win = part.reduce((a, r) => a + r.aWin, 0) / part.length;
    const lo = part[0][key], hi = part[part.length - 1][key];
    return { range: `${key==='s1'?'手数差':key==='s2'?'死牌差':'火力差'} [${lo}, ${hi}]`, win: (win * 100).toFixed(1) };
  });
  const top = sorted.slice(Math.floor(2 * sorted.length / 3));
  return [...t, { range: `顶档 [${top[0][key]}, ${top[top.length-1][key]}]`, win: (top.reduce((a, r) => a + r.aWin, 0) / top.length * 100).toFixed(1) }];
}

console.log(`有效局数 ${rows.length}（A 队胜率基线 ${(rows.reduce((a,r)=>a+r.aWin,0)/rows.length*100).toFixed(1)}%，应为 ~50%）`);
for (const key of ['s1', 's2', 's3']) {
  const { r } = corr(rows, key);
  console.log(`\n${key} 相关 r = ${r.toFixed(3)}  ${Math.abs(r) < 0.05 ? '≈ 无信息（v8 门槛）' : r > 0 ? '正相关' : '负相关'}`);
  for (const t of terciles(rows, key)) console.log(`  ${t.range.padEnd(16)} A 队胜率 ${t.win}%`);
}
