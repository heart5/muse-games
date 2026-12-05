#!/usr/bin/env node
/**
 * 专门针对「对手快走完时，我剩 1~3 张领出小牌 vs 大牌」的胜率精细对比
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { power as evalPower } from '../games/guandan/evaluation.js';

const FILE = process.argv.includes('--file')
  ? process.argv[process.argv.indexOf('--file') + 1]
  : 'data/selfplay_t5.jsonl';
const LIMIT = 300_000;

const rl = createInterface({ input: createReadStream(FILE) });

const rankPower = (rank) => {
  const order = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'];
  const i = order.indexOf(String(rank)); return i >= 0 ? i + 3 : 3;
};
function cardPower(c) {
  if (typeof c === 'string') {
    const m = c.match(/([2-9AJQK]|10)/);
    return m ? rankPower(m[1]) : 3;
  }
  if (c.isJoker) return evalPower(c, null); // 王 17/16，转调 L0 唯一牌力出口
  if (c.rank) return rankPower(c.rank); return 3;
}
function maxCardPower(cards) { return Math.max(0, ...(cards || []).map(cardPower)); }
function handPowerSum(cards) { return (cards || []).reduce((s, c) => s + cardPower(c), 0); }
function extractCards(action) {
  if (!action) return null;
  if (action.action === 'pass') return null;
  return action.cards || (action.type === 'play' ? action.cards : null);
}

const games = new Map();
let lineCount = 0;
for await (const line of rl) {
  if (lineCount >= LIMIT) break;
  lineCount++;
  if (!line.trim()) continue;
  let d;
  try { d = JSON.parse(line); } catch { continue; }
  const gid = d.gameId;
  if (!games.has(gid)) games.set(gid, { decisions: [] });
  games.get(gid).decisions.push({
    seat: d.seat, step: d.step, handSize: (d.hand || []).length,
    prevInfo: d.prevPlay, lastPlaySeat: d.lastPlaySeat,
    tier: d.tier, action: d.action, result: d.result, partnerResult: d.partnerResult,
  });
}
console.error(`已读 ${lineCount} 条决策，${games.size} 局`);

// ── 核心分析：opp-gonna-win 场景（对手剩 ≤ 我剩），领出策略 vs 胜率 ──
console.log('\n╔══════════════════════════════════════════════════════════════╗');
console.log('║  核心：对手比我快走完时，我剩 N 张领出的小/大牌胜率差        ║');
console.log('╚══════════════════════════════════════════════════════════════╝\n');

const perTier = new Map();
const DEPTH_LIMIT = [1, 2, 3, 4];  // 我剩这么多张时

for (const [, g] of games) {
  const sorted = g.decisions.slice().sort((a, b) => a.step - b.step);
  const seatHands = {};
  for (const mv of sorted) {
    seatHands[mv.seat] = mv.handSize;
    if (mv.prevInfo != null) continue;  // 只看领出
    const mySeat = mv.seat;
    const myH = mv.handSize;
    if (!DEPTH_LIMIT.includes(myH)) continue;

    const opp1 = (mySeat + 1) % 4, opp2 = (mySeat + 3) % 4;
    const oppH1 = seatHands[opp1] ?? 99, oppH2 = seatHands[opp2] ?? 99;
    const oppMin = Math.min(oppH1, oppH2);
    const partner = (mySeat + 2) % 4, parH = seatHands[partner] ?? 99;

    // 关键场景：对手快走完 (oppMin <= myH) 且我没有明显领先
    const oppGonnaWin = oppMin <= myH && parH > myH;
    if (!oppGonnaWin) continue;  // 只看对手威胁最大的场景

    const tier = mv.tier;
    if (!perTier.has(tier)) perTier.set(tier, new Map());
    const tn = perTier.get(tier);
    if (!tn.has(myH)) tn.set(myH, { small: { t: 0, w: 0 }, big: { t: 0, w: 0 }, bomb: { t: 0, w: 0 }, other: { t: 0, w: 0 } });
    const bucket = tn.get(myH);

    const cards = extractCards(mv.action);
    if (!cards) { bucket.other.t++; continue; }
    const cnt = cards.length;
    const maxP = maxCardPower(cards);
    const sumP = handPowerSum(cards);
    const isBomb = mv.action?.info?.type === 'bomb' || mv.action?.info?.type === 'four_kings';
    // 小牌：单张 < 10 或 sum < cnt*6
    const isSmall = !isBomb && (cnt === 1 && maxP < 10 || sumP < cnt * 6);
    // 大牌：max ≥ 14 (A) 或 sum ≥ cnt * 8
    const isBig = !isBomb && (maxP >= 14 || sumP >= cnt * 8);

    let label = 'other';
    if (isSmall) label = 'small';
    else if (isBig) label = 'big';
    else if (isBomb) label = 'bomb';

    const myRank = mv.result, parRank = mv.partnerResult;
    const win = (typeof myRank === 'number' && typeof parRank === 'number'
      && Math.min(myRank, parRank) <= 2);

    bucket[label].t++;
    if (win) bucket[label].w++;
  }
}

function fmt(n) { return Number(n).toFixed(1) + '%'; }
function wr(b) { return b.t ? (b.w / b.t * 100) : 0; }

for (const [tier, depthMap] of perTier) {
  console.log(`\n━━ tier${tier} ━━  (场景：oppMin ≤ 我剩 且 partner 比我多)\n`);
  for (const n of DEPTH_LIMIT) {
    const b = depthMap.get(n);
    if (!b) continue;
    const total = b.small.t + b.big.t + b.bomb.t + b.other.t;
    if (total < 20) continue;
    const totalWR = (b.small.w + b.big.w + b.bomb.w + b.other.w) / total * 100;
    console.log(`  我剩 ${n} 张领出 (共 ${total} 次, 总体胜率 ${fmt(totalWR)}):`);
    for (const k of ['small', 'big', 'bomb', 'other']) {
      const v = b[k];
      if (v.t === 0) continue;
      const label = { small: '小牌', big: '大牌', bomb: '炸弹', other: '其他' }[k];
      const myWR = wr(v);
      console.log(`    ${label.padEnd(4)}: ${v.t.toString().padStart(4)} 次 | 胜率 ${fmt(myWR)} | 占比 ${fmt(v.t/total*100)}`);
    }
    // 计算小 vs 大 的「伤害」：如果小牌也用大牌的话胜率差是多少
    const smallDelta = wr(b.big) - wr(b.small);
    if (b.small.t && b.big.t) {
      console.log(`    ▶ 小→大牌 胜率提升: +${fmt(smallDelta)} | 潜在挽回局数: ≈${(smallDelta/100*b.small.t).toFixed(0)} 局`);
    }
  }
}

// ── 进一步：我剩 1~2 张 + 对手剩 1 张 —— 这是最关键的绝杀场景 ──
console.log('\n╔══════════════════════════════════════════════════════════════╗');
console.log('║  终极场景：对手剩 1 张，我剩 1~2 张领出                       ║');
console.log('╚══════════════════════════════════════════════════════════════╝\n');

const lastLap = new Map();
for (const [, g] of games) {
  const sorted = g.decisions.slice().sort((a, b) => a.step - b.step);
  const seatHands = {};
  for (const mv of sorted) {
    seatHands[mv.seat] = mv.handSize;
    if (mv.prevInfo != null) continue;
    const mySeat = mv.seat, myH = mv.handSize;
    if (myH > 2) continue;
    const opp1 = (mySeat + 1) % 4, opp2 = (mySeat + 3) % 4;
    const oppH1 = seatHands[opp1] ?? 99, oppH2 = seatHands[opp2] ?? 99;
    const oppMin = Math.min(oppH1, oppH2);
    if (oppMin !== 1) continue;  // 只看对手正好剩 1 张

    const tier = mv.tier;
    const key = `${tier}_${myH}`;
    if (!lastLap.has(key)) lastLap.set(key, { small: { t:0, w:0 }, big: { t:0, w:0 } });
    const bucket = lastLap.get(key);

    const cards = extractCards(mv.action);
    if (!cards) continue;
    const cnt = cards.length, maxP = maxCardPower(cards), sumP = handPowerSum(cards);
    const isSmall = cnt === 1 && maxP < 10 || sumP < cnt * 6;
    const isBig = maxP >= 14 || sumP >= cnt * 8;

    const myRank = mv.result, parRank = mv.partnerResult;
    const win = Math.min(myRank ?? 9, parRank ?? 9) <= 2;

    if (isSmall) { bucket.small.t++; if (win) bucket.small.w++; }
    else if (isBig) { bucket.big.t++; if (win) bucket.big.w++; }
  }
}

for (const [key, b] of lastLap) {
  const [tier, n] = key.split('_');
  const total = b.small.t + b.big.t;
  if (total < 5) continue;
  const smallWR = b.small.t ? (b.small.w / b.small.t * 100) : 0;
  const bigWR = b.big.t ? (b.big.w / b.big.t * 100) : 0;
  const gap = bigWR - smallWR;
  console.log(`  tier${tier} / 我剩${n}张领出 / 对手剩1张:`);
  console.log(`    小牌: ${b.small.t} 次 | 胜率 ${fmt(smallWR)}`);
  console.log(`    大牌: ${b.big.t} 次 | 胜率 ${fmt(bigWR)}`);
  console.log(`    ➤ 大牌多赢 +${fmt(gap)}% | 小牌导致损失 ≈${(gap/100*b.small.t).toFixed(0)} 局`);
}

console.log('\n✓ 分析完成');
