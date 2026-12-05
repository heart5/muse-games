// 赢面预测器（逻辑回归）：从自我对弈数据学「局面 → 最终名次价值」
// 纯 Node，无外部依赖。模型就是一个线性权重向量，推理是 sigmoid(w·x)。
//
// 特征维度：21（全部归一化到 0~1）
//   0  handCount / 27
//   1  partner 剩余手数 / 27
//   2  opponent1 剩余手数 / 27
//   3  opponent2 剩余手数 / 27
//   4..10  手牌牌型数量：bombs, flushStraight, triples, pairs, straights,
//          plates, consecPairs（每种 /5 截断）
//   11 手牌总 power / 400（cardValue 求和，clamp 到 1）
//   12 是否有红桃级牌（百搭）0/1
//   13 是否有大王 0/1
//   14 是否有小王 0/1
//   15 isLead（prevPlay == null）
//   16 prevPlay.power / 100（clamp 到 1）
//   17 played 长度 / 108
//   18 (seat - dealerSeat + 4) % 4 / 4
//   19 (lastPlaySeat - dealerSeat + 4) % 4 / 4（无 lastPlay 记 0）
//   20 常量 1（偏置）
//
// 不使用手牌的具体 id / one-hot 108 张牌，保证泛化到新牌局。

import { identify } from './identify.js';
import { cardValue, isWild } from './rules.js';
import { readFileSync } from 'node:fs';

export const FEATURE_NAMES = [
  'handCount', 'partnerCards', 'opp1Cards', 'opp2Cards',
  'bombs', 'flushStraight', 'triples', 'pairs', 'straights', 'plates', 'consecPairs',
  'handPower', 'hasWild', 'hasBigJoker', 'hasSmallJoker',
  'isLead', 'prevPower', 'playedProgress', 'seatRel', 'lastSeatRel', 'bias',
];

export const FEATURE_COUNT = FEATURE_NAMES.length;

// 牌型 → 特征下标（只对手牌里能识别出的牌型计数）
const TYPE_INDEX = {
  bomb: 4,
  four_kings: 4,
  flush_straight: 5,
  triple: 6,
  triple_pair: 6,           // 三带对也算有「三同张」
  pair: 7,
  straight: 8,
  plate: 9,
  consecutive_pairs: 10,
};

function clamp01(x) {
  if (Number.isNaN(x)) return 0;
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

// 数据文件里手牌只存 id（如 '♠A_0' / 'joker_big_0'），需要解析出 rank/suit/isJoker。
// recordFromGame 传的是完整对象，直接用即可。
function parseCard(c) {
  if (c && c.rank !== undefined) return c;       // 已经是完整对象
  const id = typeof c === 'string' ? c : (c?.id || '');
  if (id.startsWith('joker_')) {
    const big = id.startsWith('joker_big');
    return { id, rank: big ? '大' : '小', suit: '王', isJoker: true, isBig: big };
  }
  // 形如 '♠A_0'：第一个字符是花色，中间是点数，最后是副数
  const m = /^([♠♥♣♦])(.+)_(\d+)$/.exec(id);
  if (m) return { id, rank: m[2], suit: m[1], isJoker: false };
  return { id, rank: undefined, suit: undefined, isJoker: false };
}

const RANK_INDEX = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, 10: 10, J: 11, Q: 12, K: 13, A: 14 };
function rankNum(rank) { return RANK_INDEX[rank] ?? 0; }

/**
 * 从一条局面记录抽特征。
 * @param {object} rec JSONL 中的一行（至少要手牌、各方剩余、上家、played、gameId）
 * @returns {Float64Array} 长度 FEATURE_COUNT 的特征向量
 */
export function featurize(rec) {
  const x = new Float64Array(FEATURE_COUNT);
  // 统一解析：数据文件存的是 id 字符串，实时局面传的是完整对象
  const hand = (rec.hand || []).map(parseCard);
  const level = rec.level || '2';

  // 0: 手牌数
  x[0] = clamp01(hand.length / 27);

  // 1~3: 队友 / 两个对手的剩余手数
  x[1] = clamp01((rec.partner ?? 0) / 27);
  const opps = rec.opponents || [];
  x[2] = clamp01((opps[0] ?? 0) / 27);
  x[3] = clamp01((opps[1] ?? 0) / 27);

  // 4~10: 手牌里各牌型的数量。
  // 只对手牌整体与其子集识别一次牌型分布——用「按点数/花色分组」近似，
  // 避免 enumeratePlays 的指数级候选（训练时 113 万行跑不动全量枚举）。
  {
    const bombs = new Map();       // rank -> count（含百搭补齐）
    const suits = new Map();       // suit -> ranks[]
    let wild = 0, bigJoker = 0, smallJoker = 0, powerSum = 0;
    const rankCount = new Map();

    for (const c of hand) {
      powerSum += cardValue(c, level);
      if (c.isJoker) {
        if (c.isBig) bigJoker++; else smallJoker++;
        continue;
      }
      if (isWild(c, level)) { wild++; continue; }
      rankCount.set(c.rank, (rankCount.get(c.rank) || 0) + 1);
      bombs.set(c.rank, (bombs.get(c.rank) || 0) + 1);
      if (!suits.has(c.suit)) suits.set(c.suit, []);
      suits.get(c.suit).push(c);
    }

    // 炸弹：同点数 ≥3 张 + 百搭能补到 4；或同点数 ≥4
    let bombCount = 0;
    for (const [, cnt] of bombs) if (cnt + wild >= 4) bombCount++;
    x[4] = clamp01(bombCount / 5);

    // 同花顺：同花色里连续 5 张（用 identify 判定，便宜且准确）
    let flushCount = 0;
    for (const [, arr] of suits) {
      if (arr.length >= 5) {
        const info = identify(arr.slice(0, 5), level);
        if (info && (info.bombLevel === 5 || info.isFlush)) flushCount++;
      }
    }
    x[5] = clamp01(flushCount / 5);

    // 三同张 / 对子 / 顺子 / 钢板 / 连对：用 identify 对整手牌贪心切分统计
    let triples = 0, pairs = 0, straights = 0, plates = 0, consecPairs = 0;
    // 按点数分组（不含百搭）
    const byRank = new Map();
    for (const [rank, cnt] of rankCount) {
      if (!byRank.has(cnt)) byRank.set(cnt, []);
      byRank.get(cnt).push(rank);
    }
    for (const [cnt, ranks] of byRank) {
      if (cnt >= 3) triples += ranks.length;
      else if (cnt === 2) pairs += ranks.length;
    }
    // 顺子 / 钢板 / 连对：用 identify 在整手牌上探测连续结构
    // （这里是粗粒度近似：连续点数的组数）
    const ranks = [...rankCount.keys()]
      .map(rankNum)
      .sort((a, b) => a - b);
    let run = 0;
    for (let i = 0; i < ranks.length; i++) {
      if (i > 0 && ranks[i] === ranks[i - 1] + 1) run++;
      else run = 1;
      if (run >= 5) straights++;
    }
    // 钢板：连续三个「同点数 ≥3 张」的组
    const tripleRuns = [...rankCount.entries()]
      .filter(([, cnt]) => cnt >= 3)
      .map(([r]) => rankNum(r))
      .sort((a, b) => a - b);
    let trun = 0;
    for (let i = 0; i < tripleRuns.length; i++) {
      if (i > 0 && tripleRuns[i] === tripleRuns[i - 1] + 1) trun++;
      else trun = 1;
      if (trun >= 2) plates++;
    }
    // 连对：连续三个「点数恰好 2 张」的组
    const pairRuns = [...rankCount.entries()]
      .filter(([, cnt]) => cnt === 2)
      .map(([r]) => rankNum(r))
      .sort((a, b) => a - b);
    let prun = 0;
    for (let i = 0; i < pairRuns.length; i++) {
      if (i > 0 && pairRuns[i] === pairRuns[i - 1] + 1) prun++;
      else prun = 1;
      if (prun >= 3) consecPairs++;
    }

    x[6] = clamp01(triples / 5);
    x[7] = clamp01(pairs / 5);
    x[8] = clamp01(straights / 5);
    x[9] = clamp01(plates / 5);
    x[10] = clamp01(consecPairs / 5);

    // 11: 总 power / 400
    x[11] = clamp01(powerSum / 400);
    // 12~14: 百搭 / 大王 / 小王
    x[12] = wild > 0 ? 1 : 0;
    x[13] = bigJoker > 0 ? 1 : 0;
    x[14] = smallJoker > 0 ? 1 : 0;
  }

  // 15~16: 上家牌型
  const prev = rec.prevPlay;
  x[15] = prev ? 0 : 1;                                   // isLead
  x[16] = prev ? clamp01((prev.power || 0) / 100) : 0;

  // 17: 出牌进度
  x[17] = clamp01((rec.played || []).length / 108);

  // 18~19: seat / lastPlaySeat 相对 dealerSeat 的距离
  // dealerSeat = gi % 4（gen_dataset.mjs 的规则），gi 从 gameId 'gNNN' 反推
  let dealerSeat = 0;
  if (typeof rec.gameId === 'string' && rec.gameId[0] === 'g') {
    const gi = Number(rec.gameId.slice(1));
    if (Number.isFinite(gi)) dealerSeat = ((gi % 4) + 4) % 4;
  } else if (typeof rec.seed === 'number') {
    // 兜底：seed = 700000 + gi*13 + ...，无法精确反推时按 0
    dealerSeat = 0;
  }
  const seat = rec.seat ?? 0;
  x[18] = (((seat - dealerSeat) % 4 + 4) % 4) / 4;
  const lastSeat = rec.lastPlaySeat;
  x[19] = (lastSeat === null || lastSeat === undefined)
    ? 0
    : ((((lastSeat - dealerSeat) % 4) + 4) % 4) / 4;

  // 20: 偏置
  x[20] = 1;

  return x;
}

export function sigmoid(z) {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

/**
 * 从 game 状态现构一条 rec（用于 MCTS 收尾估值）。
 * game.hands[seat] 是 card 对象数组；这里转成只需要 id 的轻量结构。
 */
export function recordFromGame(g, seat) {
  const partner = (seat + 2) % 4;
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const lp = g.lastPlay;
  const hand = g.hands[seat] || [];
  return {
    gameId: 'g' + (g.seed ?? 0),
    seed: g.seed ?? 0,
    level: g.level,
    seat,
    hand: hand.map((c) => ({ id: c.id, rank: c.rank, suit: c.suit, isJoker: !!c.isJoker, isBig: !!c.isBig })),
    partner: (g.hands[partner] || []).length,
    opponents: opps.map((s) => (g.hands[s] || []).length),
    prevPlay: lp ? { type: lp.info?.type, power: lp.info?.power ?? 0 } : null,
    lastPlaySeat: g.lastPlaySeat ?? null,
    // 必须与训练数据的 playedProgress 口径一致（训练均值 0.753）。
    // 留空会让该特征恒为 0，模型从未见过这个取值 → 预测严重失准。
    // 从 history 统计已出过的牌 id。
    played: (g.history || []).filter((h) => h.action === 'play' && h.cards)
      .flatMap((h) => h.cards.map((c) => c.id)),
  };
}

/**
 * 加载模型（JSON 文件，纯同步读一次）。
 * @returns {object|null} 模型对象，文件不存在/格式错时返回 null（优雅降级）
 */
export function loadValueModel(path) {
  try {
    const raw = readFileSync(path, 'utf8');
    const model = JSON.parse(raw);
    if (!Array.isArray(model.weights) || model.weights.length !== FEATURE_COUNT) return null;
    return model;
  } catch {
    return null;
  }
}

/**
 * 预测赢面（0~1）。model 为 null 时返回 0.5（中性）。
 */
export function predictValue(model, rec) {
  if (!model) return 0.5;
  const x = featurize(rec);
  const w = model.weights;
  let z = 0;
  for (let i = 0; i < x.length; i++) z += w[i] * x[i];
  return sigmoid(z);
}
