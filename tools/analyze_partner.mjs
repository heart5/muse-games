#!/usr/bin/env node
/**
 * 分析 selfplay 数据里的两类问题：
 *
 * 问题 1：敌方搭档互压
 *   掼蛋搭档是 (seat+2)%4，所以 seat+1 和 seat+3 是敌方搭档。
 *   我们记录「敌方搭档之间是否经常相互压牌」—— 尤其是大张数/大牌力的互压。
 *
 * 问题 2：残局从小往大出，给对手先走
 *   当玩家剩很少牌（≤5）时，出的牌力应该是「我能控制的最大可能」，
 *   而不是「我手里最小的单张」。
 *
 * 用法：node tools/analyze_partner.mjs [--file data/selfplay_t5.jsonl] [--limit 50000]
 */

import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { power as evalPower } from '../games/guandan/evaluation.js';

const FILE = process.argv.includes('--file')
  ? process.argv[process.argv.indexOf('--file') + 1]
  : 'data/selfplay_t5.jsonl';
const LIMIT = process.argv.includes('--limit')
  ? Number(process.argv[process.argv.indexOf('--limit') + 1])
  : 100_000;

const rl = createInterface({ input: createReadStream(FILE) });

// 把一个 action 里的 cards 提取出来（兼容不同格式）
function extractCards(action) {
  if (!action) return null;
  if (action.action === 'pass') return null;
  if (action.cards) return action.cards;
  if (action.type === 'play') return action.cards;
  return null;
}

// 计算一批牌的总 power（简单版本：length * 平均权重）
// 掼蛋里 A=14, K=13, ..., 4=4, 3=3, 2=15, level=15, joker=16/17
const rankPower = (rank) => {
  const order = ['3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A', '2'];
  const i = order.indexOf(String(rank));
  return i >= 0 ? i + 3 : 0;
};
function handPowerSum(cards) {
  if (!cards || !cards.length) return 0;
  return cards.reduce((s, c) => {
    if (typeof c === 'string') {
      // "♦4_1" 这种格式：rank 在第二位
      const m = c.match(/([2-9AJQK]|10)/);
      return s + (m ? rankPower(m[1]) : 3);
    }
    if (c.isJoker) return s + evalPower(c, null); // 王 17/16，转调 L0 唯一牌力出口
    return s + rankPower(c.rank);
  }, 0);
}

// 收集每个 game 的完整对局，然后做分析
const games = new Map();  // gameId -> { plays: [{seat, action, prevSeat}] }
let lineCount = 0;
let sampleGames = 0;

for await (const line of rl) {
  if (lineCount >= LIMIT) break;
  lineCount++;
  if (!line.trim()) continue;
  let d;
  try { d = JSON.parse(line); } catch { continue; }
  const gid = d.gameId;
  if (!games.has(gid)) games.set(gid, { plays: [], seats: new Map() });
  const g = games.get(gid);
  // 记录每个 seat 的 tier
  if (!g.seats.has(d.seat)) g.seats.set(d.seat, d.tier);
  g.plays.push({
    seat: d.seat,
    step: d.step,
    lastPlaySeat: d.lastPlaySeat,
    prevInfo: d.prevPlay,
    handSize: (d.hand || []).length,
    action: d.action,
  });
  if (games.size % 10000 === 0 && games.size !== sampleGames) {
    sampleGames = games.size;
    console.error(`... 已读 ${lineCount} 条，${games.size} 局`);
  }
}

console.error(`读入 ${lineCount} 条决策，覆盖 ${games.size} 局`);

// ── 问题 1 分析：敌方搭档之间的互压 ──────────────────────────
console.log('\n========== 问题 1：敌方搭档互压分析 ==========\n');

const mutualStats = {
  totalFollow: 0,
  partnerFollow: 0,        // 队友接队友（正常）
  enemyPartnerFollow: 0,   // 敌方搭档之间互相跟 → 用户说的问题
  enemyPartnerFollowBig: 0, // 敌方搭档互压且动用大牌（power ≥13）
};

const mutualByTier = new Map();  // tier -> stats

for (const [, g] of games) {
  // 按 step 排序
  const sorted = g.plays.slice().sort((a, b) => a.step - b.step);
  for (let i = 0; i < sorted.length; i++) {
    const mv = sorted[i];
    const prevSeat = mv.lastPlaySeat;
    if (prevSeat == null) continue;
    if (mv.seat === prevSeat) continue;  // 领出
    if (mv.action?.type === 'pass' || mv.action?.action === 'pass') continue;

    mutualStats.totalFollow++;
    const seat = mv.seat;
    const partner = (seat + 2) % 4;
    const tier = g.seats.get(seat);

    if (!mutualByTier.has(tier)) mutualByTier.set(tier, { ...mutualStats, totalFollow: 0 });
    const ts = mutualByTier.get(tier);

    if (prevSeat === partner) {
      mutualStats.partnerFollow++;
      ts.partnerFollow++;
    } else {
      // prevSeat 是另一个对手（敌方搭档）
      mutualStats.enemyPartnerFollow++;
      ts.enemyPartnerFollow++;
      const cards = extractCards(mv.action);
      if (cards && handPowerSum(cards) >= 39) {  // 约等于 A+K+Q 的力
        mutualStats.enemyPartnerFollowBig++;
        ts.enemyPartnerFollowBig++;
      }
    }
  }
}

console.log(`全局（所有 seat 混合）:`);
console.log(`  跟牌总次数: ${mutualStats.totalFollow}`);
console.log(`  跟队友的牌: ${mutualStats.partnerFollow} (${(mutualStats.partnerFollow / Math.max(mutualStats.totalFollow, 1) * 100).toFixed(1)}%)`);
console.log(`  跟敌方搭档的牌: ${mutualStats.enemyPartnerFollow} (${(mutualStats.enemyPartnerFollow / Math.max(mutualStats.totalFollow, 1) * 100).toFixed(1)}%)`);
console.log(`  跟敌方搭档的大牌压: ${mutualStats.enemyPartnerFollowBig}`);

console.log(`\n按 tier 分:`);
for (const [tier, s] of mutualByTier) {
  console.log(`  tier${tier}: 跟敌方搭档 ${s.enemyPartnerFollow}/${s.totalFollow} = ${(s.enemyPartnerFollow / Math.max(s.totalFollow, 1) * 100).toFixed(1)}%`);
}

// 关键比率：敌方搭档跟牌 / 队友跟牌。理论上应该 >1（因为敌方两个人都会跟），
// 但如果「敌方搭档的跟牌力」远高于预期，就说明他们在互压。
// 更精确的度量：在「敌方搭档领出的那一轮」，下一个跟牌的是不是另一个敌方搭档
// （而不是被压的一方或自己队友）—— 即一个 seat 出完之后，跳过 partner 和 target，
// 先被另一个 enemy 压了。

// ── 问题 2 分析：残局出牌是否合理 ─────────────────────────────
console.log('\n========== 问题 2：残局出牌策略分析 ==========\n');

const endgameStats = {
  totalLead: 0,      // 自己领出
  smallLead: 0,      // 残局领出小牌（单张、低 power）
  bigLead: 0,        // 残局领出大牌（炸弹或 power≥14）
  leadByHand: {},    // 按剩余手数分桶
};

const endgameByTier = new Map();

// 重新按 game 顺序构建每一轮（seatPlays 完整轮次）
for (const [, g] of games) {
  const sorted = g.plays.slice().sort((a, b) => a.step - b.step);
  for (const mv of sorted) {
    if (mv.prevInfo != null) continue;   // 不是领出就跳过
    const cards = extractCards(mv.action);
    if (!cards) continue;

    const handSize = mv.handSize;
    if (handSize > 8) continue;          // 只看 ≤8 张的残局

    endgameStats.totalLead++;
    const tier = g.seats.get(mv.seat);
    if (!endgameByTier.has(tier)) endgameByTier.set(tier, { totalLead: 0, smallLead: 0, bigLead: 0, buckets: {} });
    const ts = endgameByTier.get(tier);
    ts.totalLead++;

    const pwr = handPowerSum(cards);
    const cardCount = cards.length;

    // 定义「小牌」：单张 + power < 10 (10 以下) 或 power 总和 < cardCount * 5
    const isSmall = (cardCount === 1 && pwr < 10) || pwr < cardCount * 5;
    const isBig = pwr >= 14 || (cards.length >= 1 && pwr >= 16);

    if (isSmall) { endgameStats.smallLead++; ts.smallLead++; }
    if (isBig) { endgameStats.bigLead++; ts.bigLead++; }

    const bucket = handSize;
    if (!ts.buckets[bucket]) ts.buckets[bucket] = { total: 0, small: 0, big: 0, avgPower: 0, pwrSum: 0 };
    ts.buckets[bucket].total++;
    ts.buckets[bucket].pwrSum += pwr;
    if (isSmall) ts.buckets[bucket].small++;
    if (isBig) ts.buckets[bucket].big++;
  }
}

console.log(`全局（自己领出，剩余 ≤8 张）:`);
console.log(`  总领出次数: ${endgameStats.totalLead}`);
console.log(`  小牌领出: ${endgameStats.smallLead} (${(endgameStats.smallLead / Math.max(endgameStats.totalLead, 1) * 100).toFixed(1)}%)`);
console.log(`  大牌领出: ${endgameStats.bigLead} (${(endgameStats.bigLead / Math.max(endgameStats.totalLead, 1) * 100).toFixed(1)}%)`);

console.log(`\n按 tier 分（剩余张数分桶）:`);
for (const [tier, s] of endgameByTier) {
  console.log(`\n  --- tier${tier} ---`);
  const sortedBuckets = Object.entries(s.buckets).sort((a, b) => Number(a[0]) - Number(b[0]));
  for (const [size, b] of sortedBuckets) {
    const avgPwr = (b.pwrSum / Math.max(b.total, 1)).toFixed(1);
    console.log(`    剩 ${size} 张: ${b.total} 次领出 | 小${b.small} 大${b.big} | 平均出牌力 ${avgPwr}`);
  }
}

// ── 补充：「只剩 2 张时出了什么」的详细分布 ──────────────────
console.log('\n========== 补充：剩 2 张 / 剩 1 张 时的领出明细 ==========\n');

const nearFinishByTier = new Map();

for (const [, g] of games) {
  const sorted = g.plays.slice().sort((a, b) => a.step - b.step);
  for (const mv of sorted) {
    if (mv.prevInfo != null) continue;
    const cards = extractCards(mv.action);
    if (!cards) continue;
    if (mv.handSize > 2) continue;   // 只看 1~2 张
    const tier = g.seats.get(mv.seat);
    if (!nearFinishByTier.has(tier)) nearFinishByTier.set(tier, { bySize: { 1: [], 2: [] } });
    const bucket = nearFinishByTier.get(tier).bySize[mv.handSize];
    bucket.push({
      cards,
      pwr: handPowerSum(cards),
      count: cards.length,
    });
  }
}

for (const [tier, s] of nearFinishByTier) {
  console.log(`\n  --- tier${tier} ---`);
  for (const [size, arr] of Object.entries(s.bySize)) {
    if (!arr.length) continue;
    const avgPwr = (arr.reduce((a, b) => a + b.pwr, 0) / arr.length).toFixed(1);
    // 出单张的比例
    const singles = arr.filter(x => x.count === 1).length;
    // 出小牌 (pwr < 10) 的比例
    const small = arr.filter(x => x.pwr < 10).length;
    console.log(`    剩 ${size} 张领出: ${arr.length} 次 | 平均出牌力 ${avgPwr} | 单张 ${singles}/${arr.length} | 小牌 ${small}/${arr.length}`);
  }
}

// ── 关键洞察：敌方搭档互压是否导致大牌浪费 ──────────────────
console.log('\n========== 问题 1 深入：敌方搭档互压的大牌消耗 ==========\n');

const bigWaste = {
  totalBigPlay: 0,
  bigAgainstPartner: 0,    // 用大牌压队友的牌 → 浪费
  bigAgainstEnemy: 0,      // 用大牌压敌人的牌 → 合理
  bigAgainstEnemyPartner: 0, // 用大牌压敌方搭档 → 用户说的情况
};
const bigWasteByTier = new Map();

for (const [, g] of games) {
  const sorted = g.plays.slice().sort((a, b) => a.step - b.step);
  // 记录领出座位
  let leadSeat = null;
  for (const mv of sorted) {
    if (mv.prevInfo == null) {
      leadSeat = mv.seat;
      continue;
    }
    const cards = extractCards(mv.action);
    if (!cards) continue;
    const pwr = handPowerSum(cards);
    const isBig = pwr >= 14 || cards.length === 1 && pwr >= 13;  // A以上算大牌
    if (!isBig) continue;

    bigWaste.totalBigPlay++;
    const tier = g.seats.get(mv.seat);
    if (!bigWasteByTier.has(tier)) bigWasteByTier.set(tier, { ...bigWaste, totalBigPlay: 0 });
    const ts = bigWasteByTier.get(tier);
    ts.totalBigPlay++;

    const partner = (mv.seat + 2) % 4;
    if (leadSeat === partner) { bigWaste.bigAgainstPartner++; ts.bigAgainstPartner++; }
    else {
      bigWaste.bigAgainstEnemy++; ts.bigAgainstEnemy++;
      // leadSeat 是敌方搭档
      bigWaste.bigAgainstEnemyPartner++; ts.bigAgainstEnemyPartner++;
    }
  }
}

console.log(`\n全局:`);
console.log(`  出大牌总次数: ${bigWaste.totalBigPlay}`);
console.log(`  大牌压队友: ${bigWaste.bigAgainstPartner} (${(bigWaste.bigAgainstPartner / Math.max(bigWaste.totalBigPlay, 1) * 100).toFixed(1)}%)`);
console.log(`  大牌压敌人: ${bigWaste.bigAgainstEnemy}`);
console.log(`  大牌压敌方搭档: ${bigWaste.bigAgainstEnemyPartner}`);

console.log(`\n按 tier:`);
for (const [tier, s] of bigWasteByTier) {
  console.log(`  tier${tier}: 大牌压队友 ${s.bigAgainstPartner}/${s.totalBigPlay} = ${(s.bigAgainstPartner / Math.max(s.totalBigPlay, 1) * 100).toFixed(1)}% | 大牌压敌方搭档 ${s.bigAgainstEnemyPartner}/${s.totalBigPlay} = ${(s.bigAgainstEnemyPartner / Math.max(s.totalBigPlay, 1) * 100).toFixed(1)}%`);
}

console.log('\n✓ 分析完成');
