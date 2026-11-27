// 掼蛋 AI：三种风格
// aggressive 激进：抢出牌权、爱炸、不保守留牌
// conservative 保守：先出小牌、留大牌、少炸
// balanced 平衡：看局势，关键时刻才出手

import { identify, canBeat } from './identify.js';
import { RANKS } from './rules.js';

const STYLE = {
  aggressive: { bombWillingness: 0.95, leadAggression: 0.85, hoardBigCards: 0.15, riskTolerance: 0.9 },
  conservative: { bombWillingness: 0.35, leadAggression: 0.25, hoardBigCards: 0.8, riskTolerance: 0.3 },
  balanced: { bombWillingness: 0.6, leadAggression: 0.5, hoardBigCards: 0.5, riskTolerance: 0.6 },
};

function power(c) {
  if (c.isJoker) return c.isBig ? 1000 : 900;
  return RANKS.indexOf(c.rank) + 2;
}

// 手牌里所有可能的出牌组合
export function enumeratePlays(hand, level, prevInfo) {
  const results = [];
  const n = hand.length;

  // 单张
  for (const c of hand) {
    const info = identify([c], level);
    if (info) results.push({ cards: [c], info });
  }
  // 对子、三张、炸弹（按点数分组）
  const byRank = new Map();
  for (const c of hand) {
    if (c.isJoker) {
      const k = `joker_${c.rank}`;
      if (!byRank.has(k)) byRank.set(k, []);
      byRank.get(k).push(c);
    } else {
      if (!byRank.has(c.rank)) byRank.set(c.rank, []);
      byRank.get(c.rank).push(c);
    }
  }
  for (const [rank, arr] of byRank) {
    if (arr.length >= 2) {
      const info = identify(arr.slice(0, 2), level);
      if (info) results.push({ cards: arr.slice(0, 2), info });
    }
    if (arr.length >= 3) {
      const info = identify(arr.slice(0, 3), level);
      if (info) results.push({ cards: arr.slice(0, 3), info });
    }
    if (arr.length >= 4) {
      for (let k = 4; k <= arr.length; k++) {
        const info = identify(arr.slice(0, k), level);
        if (info) results.push({ cards: arr.slice(0, k), info });
      }
    }
  }

  // 顺子（5 连）
  const uniq = new Map();
  for (const c of hand) {
    if (c.isJoker) continue;
    const v = RANKS.indexOf(c.rank) + 2;
    if (!uniq.has(v)) uniq.set(v, []);
    uniq.get(v).push(c);
  }
  const vals = [...uniq.keys()].sort((a, b) => a - b);
  for (let i = 0; i < vals.length; i++) {
    const seq = [];
    for (let j = i; j < vals.length && seq.length < 5; j++) {
      if (seq.length === 0 || vals[j] === vals[j - 1] + 1) seq.push(vals[j]);
      else break;
    }
    if (seq.length === 5 && seq[0] >= 3) {
      const cards = seq.map((v) => uniq.get(v)[0]);
      const info = identify(cards, level);
      if (info) results.push({ cards, info });
    }
  }

  // 过滤：能压过 prevInfo
  const filtered = prevInfo ? results.filter((p) => canBeat(p.info, prevInfo)) : results;
  return filtered;
}

/**
 * AI 决策
 * @returns {{action: 'play'|'pass', cards?: Array}}
 */
export function decide(game, seat, styleName = 'balanced') {
  const style = STYLE[styleName] || STYLE.balanced;
  const hand = game.hands[seat];
  if (hand.length === 0) return { action: 'pass' };

  const prev = game.lastPlay ? game.lastPlay.info : null;
  const isLead = !prev;
  const plays = enumeratePlays(hand, game.level, prev);

  if (plays.length === 0) return { action: 'pass' };

  // 判断是否最后一张（能赢就出）
  const finishImmediately = plays.filter((p) => p.cards.length === hand.length);
  if (finishImmediately.length > 0) {
    return { action: 'play', cards: finishImmediately[0].cards };
  }

  // 队友是当前出牌者，不要压
  if (prev && game.lastPlaySeat !== null && (game.lastPlaySeat + 2) % 4 === seat) {
    // 队友出的牌，除非我们能一把走完，否则放过
    return { action: 'pass' };
  }

  // 打分
  const scored = plays.map((p) => {
    let score = 0;
    const isBomb = p.info.type === 'bomb' || p.info.type === 'four_kings';
    const cardPowers = p.cards.map(power);
    const avgPower = cardPowers.reduce((a, b) => a + b, 0) / cardPowers.length;
    const maxPower = Math.max(...cardPowers);

    if (isBomb) {
      score -= (1 - style.bombWillingness) * 200;
      score += 50;
    } else {
      // 非炸弹：越小越优先（省大牌）
      score -= avgPower * (1 - style.hoardBigCards);
    }

    // 出牌张数多（快速减牌）加分
    score += p.cards.length * (isLead ? 8 : 4) * style.leadAggression;

    // 全是小牌加分
    if (maxPower <= 10) score += 15;

    // 激进风格：接管出牌权加分
    if (!isLead && style.riskTolerance > 0.6) score += 10;

    // 手里剩牌少，更需要主动
    if (hand.length <= 6) score += 20;

    return { ...p, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];

  // 保守风格：如果非炸弹且会拆大牌，考虑过
  if (!isLead && style.hoardBigCards > 0.7) {
    const usesBig = best.cards.some((c) => power(c) >= 14);
    const usesBomb = best.info.type === 'bomb';
    if (usesBomb && Math.random() > style.bombWillingness) return { action: 'pass' };
    if (usesBig && hand.length > 10 && Math.random() > 0.4) return { action: 'pass' };
  }

  return { action: 'play', cards: best.cards };
}

export { STYLE };
