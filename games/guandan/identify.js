// 掼蛋牌型识别：输入一手牌，返回 { type, rank, cards } 或 null
import { groupByRank, isWild, naturalValue, RANKS } from './rules.js';

/**
 * 识别一手牌的牌型
 * @param {Array} cards 出的牌
 * @param {string} level 当前级牌点数
 * @returns {null | {type: string, power: number, bombLevel?: number, label: string}}
 */
export function identify(cards, level) {
  if (!cards || cards.length === 0) return null;
  const n = cards.length;
  const { groups, wilds } = groupByRank(cards, level);
  const wildCount = wilds.length;

  // 四大天王：两张大两王两张小王
  const bigJokers = cards.filter((c) => c.isJoker && c.isBig).length;
  const smallJokers = cards.filter((c) => c.isJoker && !c.isBig).length;
  if (n === 4 && bigJokers === 2 && smallJokers === 2) {
    return { type: 'four_kings', power: 10000, bombLevel: 7, label: '四大天王' };
  }

  // 炸弹判定（同点数 4 张及以上，不含王）
  if (n >= 4 && !cards.some((c) => c.isJoker)) {
    const bomb = detectBomb(groups, wildCount, n);
    if (bomb) return bomb;
  }

  // 同花顺（5 张同花色连续）
  if (n === 5) {
    const flush = detectFlushStraight(cards, level);
    if (flush) return flush;
  }

  // 普通牌型
  if (n === 1) {
    const c = cards[0];
    return { type: 'single', power: cardPower(c, level), label: '单张' };
  }

  if (n === 2) {
    const p = detectSameRank(cards, level, 2);
    if (p) return { type: 'pair', power: p.power, label: '对子' };
  }

  if (n === 3) {
    const t = detectSameRank(cards, level, 3);
    if (t) return { type: 'triple', power: t.power, label: '三同张' };
  }

  if (n === 5) {
    // 三带对
    const tp = detectTriplePair(cards, level);
    if (tp) return tp;
    // 顺子
    const st = detectStraight(cards, level);
    if (st) return st;
  }

  if (n === 6) {
    const cp = detectConsecutivePairs(cards, level);
    if (cp) return cp;
    const pl = detectPlate(cards, level);
    if (pl) return pl;
  }

  return null;
}

function cardPower(c, level) {
  // 与 rules.cardValue 一致
  if (c.isJoker) return c.isBig ? 1000 : 900;
  if (c.rank === level) return 800;
  return RANKS.indexOf(c.rank) + 2;
}

// 同点数（对子/三同张），万能牌补齐
function detectSameRank(cards, level, size) {
  if (cards.length !== size) return null;
  const { groups, wilds } = groupByRank(cards, level);
  if (groups.size === 0) return null; // 全万能牌，不可以
  if (groups.size > 1) return null;
  const [key, arr] = [...groups.entries()][0];
  if (arr.length + wilds.length !== size) return null;
  const sample = arr[0];
  return { power: cardPower(sample, level) };
}

// 炸弹：同点数 4+ 张
function detectBomb(groups, wildCount, n) {
  if (groups.size !== 1) return null;
  const [key, arr] = [...groups.entries()][0];
  if (arr[0].isJoker) return null;
  if (arr.length + wildCount !== n) return null;
  if (n < 4) return null;
  const others = Array.from(groups.values());
  if (others.length > 1) return null;
  const power = RANKS.indexOf(key) + 2;
  // 炸弹等级：6 张以上 > 同花顺 > 5 张 > 4 张
  const bombLevel = n >= 6 ? 6 : n === 5 ? 4 : 3;
  return { type: 'bomb', power, bombLevel, size: n, label: `${n}张炸弹` };
}

// 同花顺（5 张同花色连续）
function detectFlushStraight(cards, level) {
  if (cards.some((c) => c.isJoker)) return null;
  const { wilds } = groupByRank(cards, level);
  const sample = cards.filter((c) => !isWild(c, level));
  if (sample.length + wilds.length !== 5) return null;
  if (sample.length === 0) return null;
  const suit = sample[0].suit;
  if (!sample.every((c) => c.suit === suit)) return null;
  const ranks = sample.map(naturalValue);
  if (new Set(ranks).size !== ranks.length) return null; // 同点数重复不算顺子
  const sorted = [...ranks].sort((a, b) => a - b);
  if (sorted[0] < 3 || sorted[sorted.length - 1] > 14) return null; // 2 和超过 A 不进顺子
  if (sorted[sorted.length - 1] - sorted[0] > 4) return null;
  // 跨度内空缺点数必须由万能牌正好补齐
  const span = sorted[sorted.length - 1] - sorted[0] + 1;
  const missing = span - sorted.length;
  if (missing !== wilds.length) return null;
  return { type: 'bomb', power: sorted[sorted.length - 1], bombLevel: 5, size: 5, label: '同花顺', isFlush: true };
}

// 顺子（正好 5 张，A 可高可低）
function detectStraight(cards, level) {
  if (cards.some((c) => c.isJoker)) return null;
  const { wilds } = groupByRank(cards, level);
  const sample = cards.filter((c) => !isWild(c, level));
  if (sample.length === 0) return null;
  if (sample.length + wilds.length !== 5) return null;
  const ranks = sample.map(naturalValue);
  if (new Set(ranks).size !== ranks.length) return null;
  const sorted = [...ranks].sort((a, b) => a - b);
  if (sorted[0] < 3 || sorted[sorted.length - 1] > 14) return null; // 2 不进顺子
  if (sorted[sorted.length - 1] - sorted[0] > 4) return null;
  const span = sorted[sorted.length - 1] - sorted[0] + 1;
  const missing = span - sorted.length;
  if (missing !== wilds.length) return null;
  return { type: 'straight', power: sorted[sorted.length - 1], label: '顺子' };
}

// 三带对
function detectTriplePair(cards, level) {
  const { groups, wilds } = groupByRank(cards, level);
  if (groups.size > 2) return null;
  const entries = [...groups.entries()];
  // 两两组合尝试
  for (const [k, arr] of entries) {
    const restTotal = 5 - arr.length;
    if (arr.length + wilds.length < 3) continue;
  }
  // 简化版：找 3 + 2 组合
  for (const [k, a] of entries) {
    const other = entries.find(([k2]) => k2 !== k);
    if (!other) continue;
    const needA = 3 - a.length;
    const [k2, b] = other;
    const needB = 2 - b.length;
    if (needA >= 0 && needB >= 0 && needA + needB === wilds.length) {
      if (a[0].isJoker || b[0].isJoker) return null;
      return { type: 'triple_pair', power: cardPower(a[0], level), label: '三带对' };
    }
  }
  return null;
}

// 三连对（正好 3 对，最大 QQ KK AA）
function detectConsecutivePairs(cards, level) {
  if (cards.length !== 6) return null;
  const { groups, wilds } = groupByRank(cards, level);
  if (groups.size > 3) return null;
  const entries = [...groups.entries()];
  const done = [];
  let wl = wilds.length;
  for (const [k, arr] of entries) {
    let cnt = arr.length;
    if (cnt > 2) return null;
    while (cnt < 2 && wl > 0) { cnt++; wl--; }
    if (cnt !== 2) return null;
    done.push(k);
  }
  while (wl >= 2) { wl -= 2; }
  if (done.length === 3) {
    const vals = done.map((k) => RANKS.indexOf(k) + 2).sort((a, b) => a - b);
    if (vals[1] - vals[0] === 1 && vals[2] - vals[1] === 1) {
      if (vals[2] <= 14) {
        return { type: 'consecutive_pairs', power: vals[2], label: '三连对' };
      }
    }
  }
  return null;
}

// 钢板（正好 2 个三同张，连续）
function detectPlate(cards, level) {
  if (cards.length !== 6) return null;
  const { groups, wilds } = groupByRank(cards, level);
  const entries = [...groups.entries()];
  if (entries.length === 2) {
    let wl = wilds.length;
    const done = [];
    for (const [k, arr] of entries) {
      let cnt = arr.length;
      if (cnt > 3) return null;
      while (cnt < 3 && wl > 0) { cnt++; wl--; }
      if (cnt !== 3) return null;
      done.push(k);
    }
    if (wl > 0) return null;
    const vals = done.map((k) => RANKS.indexOf(k) + 2).sort((a, b) => a - b);
    if (vals[1] - vals[0] === 1 && vals[1] <= 14) {
      return { type: 'plate', power: vals[1], label: '钢板' };
    }
  }
  return null;
}

/**
 * 判断 hand 能否压过 prev
 * @returns {boolean}
 */
export function canBeat(hand, prev) {
  if (!prev) return true;
  if (hand.type === 'bomb' && prev.type === 'bomb') {
    if (hand.bombLevel !== prev.bombLevel) return hand.bombLevel > prev.bombLevel;
    return hand.power > prev.power || (hand.power === prev.power && (hand.size || 0) > (prev.size || 0));
  }
  if (hand.type === 'four_kings') return true;
  if (hand.type === 'bomb' && prev.type !== 'bomb') return true;
  if (prev.type === 'bomb' || prev.type === 'four_kings') return false;
  if (hand.type !== prev.type) return false;
  return hand.power > prev.power;
}
