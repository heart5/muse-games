#!/usr/bin/env node
/**
 * 精细分析残局：当我剩 1~3 张领出时，队友和对手各剩几张
 * 以及我出的是小牌/大牌/炸弹——判断是不是真的在拱手送分
 */
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { power as evalPower } from '../games/guandan/evaluation.js';

const FILE = process.argv.includes('--file')
  ? process.argv[process.argv.indexOf('--file') + 1]
  : 'data/selfplay_t5.jsonl';
const LIMIT = process.argv.includes('--limit')
  ? Number(process.argv[process.argv.indexOf('--limit') + 1])
  : 200_000;

const rl = createInterface({ input: createReadStream(FILE) });

const rankPower = (rank) => {
  const order = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'];
  const i = order.indexOf(String(rank));
  return i >= 0 ? i + 3 : 3;
};

function cardPower(c) {
  if (typeof c === 'string') {
    const m = c.match(/([2-9AJQK]|10)/);
    return m ? rankPower(m[1]) : 3;
  }
  if (c.isJoker) return evalPower(c, null); // 王 17/16，转调 L0 唯一牌力出口
  if (c.rank) return rankPower(c.rank);
  return 3;
}
function handPowerSum(cards) {
  return (cards || []).reduce((s, c) => s + cardPower(c), 0);
}
function maxCardPower(cards) {
  return Math.max(0, ...(cards || []).map(cardPower));
}
function cardCount(cards) { return cards?.length || 0; }

function extractCards(action) {
  if (!action) return null;
  if (action.action === 'pass') return null;
  if (action.cards) return action.cards;
  if (action.type === 'play') return action.cards;
  return null;
}

// 收集每个 game 的 seat handSize 快照（因为 selfplay 只记录"我的 hand"，
// 但我们可以通过"每个 seat 都有决策"来重建每一步各方的 handSize）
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
  const g = games.get(gid);
  g.decisions.push({
    seat: d.seat,
    step: d.step,
    handSize: (d.hand || []).length,
    prevInfo: d.prevPlay,
    lastPlaySeat: d.lastPlaySeat,
    tier: d.tier,
    action: d.action,
    result: d.result,
    partnerResult: d.partnerResult,
    level: d.level,
  });
}

console.error(`读入 ${lineCount} 条决策，覆盖 ${games.size} 局`);

// ── 问题 2 精细分析 ──────────────────────────────────────────
console.log('\n========== 精细残局分析 ==========\n');

// 对于每个"我剩 N 张领出"的情况，重建那一刻队友和对手的手牌大小
const fineStats = new Map();  // 按 tier 分
const CASES = [1, 2, 3, 4];   // 我剩这些张数时领出

for (const [, g] of games) {
  const sorted = g.decisions.slice().sort((a, b) => a.step - b.step);
  // 重建每一步的 4 方 handSize
  const seatHands = {};
  for (let i = 0; i < sorted.length; i++) {
    const mv = sorted[i];
    seatHands[mv.seat] = mv.handSize;
    if (mv.prevInfo != null) continue;   // 只看领出
    const n = mv.handSize;
    if (!CASES.includes(n)) continue;

    const partner = (mv.seat + 2) % 4;
    const opp1 = (mv.seat + 1) % 4;
    const opp2 = (mv.seat + 3) % 4;
    const myH = n;
    const parH = seatHands[partner] ?? 99;
    const oppH1 = seatHands[opp1] ?? 99;
    const oppH2 = seatHands[opp2] ?? 99;
    const oppMin = Math.min(oppH1, oppH2);
    const oppMax = Math.max(oppH1, oppH2);
    const tier = mv.tier;

    if (!fineStats.has(tier)) fineStats.set(tier, {});
    const ts = fineStats.get(tier);
    if (!ts[n]) ts[n] = { total: 0, myWin: 0, myLose: 0, winRate: 0,
      small: { total: 0, win: 0 }, big: { total: 0, win: 0 }, bomb: { total: 0, win: 0 },
      scenarios: {} };
    const bucket = ts[n];
    bucket.total++;

    // 场景标记：谁快走完
    let scenario = '';
    if (oppMin <= n) scenario = 'opp-gonna-win';
    else if (parH <= 2) scenario = 'partner-fast';
    else if (myH <= 2) scenario = 'my-fast';
    else scenario = 'normal';

    if (!bucket.scenarios[scenario]) bucket.scenarios[scenario] = { total: 0, small: 0, big: 0, myWin: 0 };
    bucket.scenarios[scenario].total++;

    const cards = extractCards(mv.action);
    const count = cardCount(cards);
    const maxP = maxCardPower(cards);
    const sumP = handPowerSum(cards);
    const isBomb = mv.action?.info?.type === 'bomb' || mv.action?.info?.type === 'four_kings';
    const isSmall = !isBomb && (count === 1 && maxP < 10) || (count <= 2 && sumP < count * 6);
    const isBig = !isBomb && maxP >= 14 || (count >= 3 && sumP >= count * 8);

    if (isSmall) { bucket.small.total++; bucket.scenarios[scenario].small++; }
    if (isBig) { bucket.big.total++; bucket.scenarios[scenario].big++; }
    if (isBomb) { bucket.bomb.total++; }

    // 结果标记（result=1/2 我方赢？需要看 result 和 partnerResult）
    // result 是这个 seat 的名次，partnerResult 是队友的名次
    // 如果 min(result, partnerResult) <= 2 我方赢
    const myRank = mv.result;
    const parRank = mv.partnerResult;
    if (typeof myRank === 'number' && typeof parRank === 'number') {
      const bestTeam = Math.min(myRank, parRank);
      const teamWin = bestTeam <= 2;
      if (teamWin) {
        bucket.myWin++;
        bucket.scenarios[scenario].myWin++;
        if (isSmall) bucket.small.win++;
        if (isBig) bucket.big.win++;
        if (isBomb) bucket.bomb.win++;
      } else {
        bucket.myLose++;
      }
    }
  }
}

for (const [tier, stats] of fineStats) {
  console.log(`\n### tier${tier} ###`);
  for (const n of CASES) {
    const b = stats[n];
    if (!b || b.total === 0) continue;
    b.winRate = ((b.myWin / Math.max(b.myWin + b.myLose, 1)) * 100).toFixed(1);
    console.log(`\n  剩 ${n} 张领出: ${b.total} 次 | 我方胜率 ${b.winRate}%`);
    // 小牌 vs 大牌 的胜率差
    const smallWR = b.small.total ? ((b.small.win / b.small.total) * 100).toFixed(1) : '-';
    const bigWR = b.big.total ? ((b.big.win / b.big.total) * 100).toFixed(1) : '-';
    const bombWR = b.bomb.total ? ((b.bomb.win / b.bomb.total) * 100).toFixed(1) : '-';
    console.log(`    小牌: ${b.small.total} 次 (win ${b.small.win}) | 胜率 ${smallWR}%`);
    console.log(`    大牌: ${b.big.total} 次 (win ${b.big.win}) | 胜率 ${bigWR}%`);
    console.log(`    炸弹: ${b.bomb.total} 次 (win ${b.bomb.win}) | 胜率 ${bombWR}%`);
    console.log(`    小 vs 大 胜率差: ${smallWR}% vs ${bigWR}%`);

    // 关键场景：对手快走完时
    for (const [sc, sb] of Object.entries(b.scenarios)) {
      if (sb.total < 10) continue;
      const wr = ((sb.myWin / Math.max(sb.total, 1)) * 100).toFixed(1);
      console.log(`    场景 [${sc}]: ${sb.total} 次 | 我方胜率 ${wr}% | 小牌 ${sb.small} 大牌 ${sb.big}`);
    }
  }
}

// ── 问题 1 精细分析：敌方搭档互压的连锁 ────────────────────
console.log('\n\n========== 问题 1 精细：敌方搭档互压导致大牌耗完 ==========\n');

const chainStats = {};  // tier -> { 总轮次, 敌方互压轮次, 最终我方受益, 我方受害 }
const bigInEnemy = { total: 0, bigByEnemy1: 0, bigByEnemy2: 0 };

for (const [, g] of games) {
  const sorted = g.decisions.slice().sort((a, b) => a.step - b.step);
  let leadSeat = null;
  let leadTier = null;
  let enemyMutualBig = 0;  // 这一轮里敌方搭档先后各出了一次大牌
  let enemyBigCount = { 1: 0, 2: 0 };
  let lastBigBy = null;

  for (const mv of sorted) {
    if (mv.prevInfo == null) {
      leadSeat = mv.seat;
      leadTier = mv.tier;
      enemyBigCount = { 1: 0, 2: 0 };
      enemyMutualBig = 0;
      lastBigBy = null;
      continue;
    }

    const cards = extractCards(mv.action);
    if (!cards) continue;
    const maxP = maxCardPower(cards);
    const isBig = maxP >= 15;  // 级牌或王以上才算大牌

    const prevSeat = mv.lastPlaySeat;
    if (prevSeat == null) continue;

    const mySeat = mv.seat;
    const partner = (mySeat + 2) % 4;

    // 只看这一轮领出者是谁 —— 如果领出者是敌方搭档 (leadSeat 是 partner 的 partner)
    // 也就是 leadSeat 是敌方两人之一
    const leadIsEnemy = leadSeat !== null && leadSeat !== mySeat && (leadSeat + 2) % 4 !== mySeat;
    // 简化：leadSeat 不是我方俩人之一就是敌方
    const my = mv.seat;
    const myPartner = (my + 2) % 4;
    const isEnemySeat = (s) => s !== my && s !== myPartner;

    if (leadSeat !== null && isEnemySeat(leadSeat) && isBig) {
      // 领出者是敌方之一，当前座位是另一个敌方 → 敌方搭档互压大牌
      const prevBigByEnemy = prevSeat !== null && isEnemySeat(prevSeat);
      if (prevBigByEnemy && my !== leadSeat) {
        // 这是敌方搭档的另一个出了大牌压前一个敌方的大牌
        if (!chainStats[leadTier]) chainStats[leadTier] = { mutualChains: 0, bigWasteByEnemy: 0 };
        chainStats[leadTier].mutualChains++;
        chainStats[leadTier].bigWasteByEnemy++;
      }
    }
  }
}

console.log(`敌方搭档互压大牌（一条链 = 敌方A出大牌被敌方B用大牌压）:`);
for (const [tier, s] of Object.entries(chainStats)) {
  console.log(`  tier${tier}: ${s.mutualChains} 次互压大牌链`);
}

// 另一个角度：一局里敌方搭档各压了几次大牌
console.log(`\n按局统计：敌方搭档各自出大牌的分布:`);
const perGameBig = { enemy1: 0, enemy2: 0, total: 0, games: 0 };
for (const [, g] of games) {
  const sorted = g.decisions.slice().sort((a, b) => a.step - b.step);
  let leadSeat = null;
  let e1 = 0, e2 = 0;
  const seats = new Set();
  for (const mv of sorted) seats.add(mv.seat);
  const sortedSeats = [...seats].sort();
  if (sortedSeats.length < 4) continue;
  // 找一对敌方搭档（假设是 seat 0 和 seat 2 的是搭档，那 seat 1 和 seat 3 是另一对）
  const enemyPairA = [1, 3];  // 这是敌方搭档
  let bigA = 0, bigB = 0;

  for (const mv of sorted) {
    const cards = extractCards(mv.action);
    if (!cards) continue;
    const maxP = maxCardPower(cards);
    if (maxP >= 15) {
      if (enemyPairA.includes(mv.seat)) {
        // 这个 seat 属于敌方搭档 A
        bigA++;
      }
    }
  }
  perGameBig.enemy1 += bigA;
  perGameBig.games++;
}
console.log(`  敌方搭档 A 出大牌累计: ${perGameBig.enemy1} (${perGameBig.games} 局, 平均 ${(perGameBig.enemy1 / perGameBig.games).toFixed(1)} 张/局)`);

console.log('\n✓ 精细分析完成');
