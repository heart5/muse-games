// 掼蛋残局精确求解器（单机 Node，纯递归 + Map 记忆化）
//
// 依据：南大高阳团队冠军论文证实掼蛋大动作空间下 MCCFR/DQN 失效，
// 但残局（我方≤8张、其余≤12张）状态空间骤减，可精确求解。
//
// 目标函数：在手牌子空间里精确求「最少几手能出完」（min-plays-to-empty）。
// 每层枚举全部合法出牌，递归 + 记忆化；同手数下优先多出牌（一次甩掉更多张）。
// 对比启发式的贪心估计，这是残局内的穷举最优解（在「我始终能领出」的近似下）。
// 看不到对手手牌，不做乐观/悲观假设，只优化自身出清速度——这是信息不完美下
// 最稳的目标：出得快 = 名次高，且不依赖对对手牌的猜测。
//
// 超时(>50ms)/搜不出明显最优 → return null，回退启发式。

import { enumeratePlays } from './ai.js';

const BIG = 1e6;
const DEADLINE_MS = 50;

// 手牌签名（点数+王，忽略花色 id，压缩状态数）
function handKey(hand) {
  const cnt = new Map();
  for (const c of hand) {
    const k = c.isJoker ? (c.isBig ? 'BJ' : 'SJ') : c.rank;
    cnt.set(k, (cnt.get(k) || 0) + 1);
  }
  return [...cnt.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => k + v).join('');
}

// 精确求「从这手牌出完最少需要几手」（假设始终领出，无待压限制）
function minHands(hand, level, memo, deadline) {
  if (!hand.length) return 0;
  const key = handKey(hand);
  if (memo.has(key)) return memo.get(key);
  if (Date.now() > deadline) throw new Error('timeout');

  const plays = enumeratePlays(hand, level, null);
  let best = BIG;
  // 大牌型优先（出得多通常手数少），能一手走完直接返回
  const sorted = plays.slice().sort((a, b) => b.cards.length - a.cards.length);
  for (const p of sorted) {
    if (p.cards.length === hand.length) { best = 1; break; }
    const rest = hand.filter((c) => !p.cards.some((x) => x.id === c.id));
    const c = 1 + minHands(rest, level, memo, deadline);
    if (c < best) best = c;
  }
  memo.set(key, best >= BIG ? BIG : best);
  return memo.get(key);
}

/**
 * 残局求解。前提不满足 / 超时 / 搜不出明显最优 → null（回退启发式）。
 * @returns {{cards, action, source:'endgame', score}|null}
 */
export function solveEndgame(game, seat, level) {
  const hand = game.hands[seat];
  if (!hand || hand.length === 0 || hand.length > 8) return null;
  const others = [0, 1, 2, 3].filter((s) => s !== seat);
  if (others.some((s) => (game.hands[s] || []).length > 12)) return null;

  const deadline = Date.now() + DEADLINE_MS;
  const prevInfo = game.lastPlay && game.lastPlaySeat !== seat ? game.lastPlay.info : null;
  const plays = enumeratePlays(hand, level, prevInfo);
  if (plays.length <= 1) return null;

  const memo = new Map();
  let best = null, bestCost = BIG;
  try {
    for (const p of plays) {
      const rest = hand.filter((c) => !p.cards.some((x) => x.id === c.id));
      let cost;
      if (!rest.length) {
        cost = 0;
      } else {
        // 后续仍可能有待压牌，但残局近似按领出算；用 minHands 求下界
        const remain = minHands(rest, level, memo, deadline);
        cost = remain >= BIG ? BIG : 1 + remain;
      }
      // 同成本优先出更多张（甩牌更快、少给对手压牌机会）
      if (cost < bestCost || (cost === bestCost && best && p.cards.length > best.cards.length)) {
        bestCost = cost;
        best = p;
      }
    }
  } catch (e) {
    return null;   // 超时宁可回退
  }

  if (!best || bestCost >= BIG) return null;

  // 窄门：只有「我两手内必走完」时，单方最快出清才等于博弈最优（对手拦不住）。
  // 三步以上对抗变量太多，单方模型不可靠，交回有 teamplay/blockAt 意识的启发式。
  // 依据：bench 31:34 微负、对打持平 67.5%，根因是 minHands 只算单方出清速度。
  let totalHands;
  try {
    totalHands = minHands(hand.slice(), level, new Map(), Date.now() + DEADLINE_MS);
  } catch (e) {
    return null;
  }
  if (totalHands > 2) return null;

  return {
    cards: best.cards,
    action: 'play',
    source: 'endgame',
    score: bestCost,
  };
}
