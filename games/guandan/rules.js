// 掼蛋牌型判定引擎
// 等级牌：当前打几，那张牌就是级牌（仅次于王）
// 万能牌：两张红桃级牌，可替代除大小王外任意牌

export const SUITS = ['♠', '♥', '♣', '♦'];
export const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

export const TYPES = {
  SINGLE: 'single',
  PAIR: 'pair',
  TRIPLE: 'triple',
  TRIPLE_PAIR: 'triple_pair', // 三带对（5张）
  STRAIGHT: 'straight',       // 顺子（正好 5 张）
  CONSECUTIVE_PAIRS: 'consecutive_pairs', // 三连对（正好 3 对）
  PLATE: 'plate',             // 钢板（正好 2 个三同张）
  BOMB: 'bomb',
  BOMB_FOUR_KINGS: 'four_kings',
};

// 生成一副牌（两副）
export function buildDeck() {
  const deck = [];
  for (let d = 0; d < 2; d++) {
    deck.push({ id: `joker_big_${d}`, rank: '大', suit: '王', isJoker: true, isBig: true });
    deck.push({ id: `joker_small_${d}`, rank: '小', suit: '王', isJoker: true, isBig: false });
    for (const r of RANKS) {
      for (const s of SUITS) {
        deck.push({ id: `${s}${r}_${d}`, rank: r, suit: s, isJoker: false });
      }
    }
  }
  return deck;
}

// 牌力值：用于比较大小（2 = 最小 A = 最大，级牌高于 A，低于王）
export function cardValue(card, level) {
  if (card.isJoker) return card.isBig ? 1000 : 900;
  if (card.rank === level) return 800; // 级牌
  const idx = RANKS.indexOf(card.rank);
  return idx + 2; // 2 -> 2, A -> 14
}

// 牌的自然序值（用于顺子，A 可以当 1 或 14，级牌在顺子里按原值）
export function naturalValue(card) {
  if (card.isJoker) return 0;
  const idx = RANKS.indexOf(card.rank);
  return idx + 2;
}

export function isWild(card, level) {
  return !card.isJoker && card.suit === '♥' && card.rank === level;
}

// 把牌按点数分组，分离万能牌
export function groupByRank(cards, level) {
  const groups = new Map();
  const wilds = [];
  for (const c of cards) {
    if (isWild(c, level)) {
      wilds.push(c);
      continue;
    }
    const key = c.isJoker ? `joker_${c.rank}` : c.rank;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  return { groups, wilds };
}
