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
// 预算超限/搜不出明显最优 → return null，回退启发式。
//
// 【L0 时钟修复 2026-12-06】原来按 Date.now() 卡 50ms 超时：同一局面在同一台机器上
// 连调两次都可能得到不同结论（残局求解过没过线取决于这一毫秒机器有多忙），
// 直接破坏「确定性基线」口径（同 seed 连跑两次 12/12 局结果不同，胜负都翻）。
// 现改为**固定节点预算**（记忆化节点计数），与机器负载完全无关，结果可复现。
// 语义不变：超预算 = 这道题放弃，回退启发式（与过去「超时放弃」同一降级路径）。

import { enumeratePlays } from './enumeration.js';

const BIG = 1e6;
// 节点预算（确定性替代 Date.now() 超时）：minHands 每展开一个记忆化新节点计 1。
// 标定：残局求解本身在小算子空间内，6000 节点单次 ≈0~35ms（实测 >50ms 的端点
// 全部来自 MCTS rollout，不是这里）。超限抛 'budget' 由调用方按原语义降级为 null
// （回退启发式）。可用 GD_EG_NODE_BUDGET 覆盖（仅测试/调参用）。
// A2 跟改：预算在 solveEndgame() 调用时读 env（原模块级 const 在
// import 时定型，同进程切 env 无效）；**固定节点预算算法不变**，确定性口径保持。
// 窄门：只有「我 N 手内必走完」才用单方出清结果。
// 2 → 3 是本次实验变量；bench 与对打都要验，别先改更宽。
const ENDGAME_MAX_HANDS = 3;

// 调试统计（只读，不影响任何决策逻辑与返回值）：
// 记录 solveEndgame 被调用 / 因 totalHands 超窄门被拒 / 实际给出解的次数。
// bench 结尾打印，用来判断放宽窄门是否真正扩大了触发面。
export const ENDGAME_STATS = { calls: 0, gateRejected: 0, solved: 0 };

// 手牌签名（点数+王，忽略花色 id，压缩状态数）
//
// 【C1 花色串键修复 2026-12-16】旧口径只按 rank→count 计数，忽略花色：
// 含红桃级牌（万能牌）或可能组成同花顺时，不同花色的手牌会共享同一 memo key，
// minHands 给出错误手数（实测 level='7' ♥7♠7♣7♠8♥6♣4♠5 误报 score 2，
// 走 straight 剩 ♥7♣7 真实 cost 3；正确应走 pair77 剩 5 张 1 手 → cost 2）。
// 新增实验开关 GD_ENDGAME_SUIT_KEY（默认 0）：
//   关（默认）：沿用旧口径逐字节等价，保护既有 400 对结论与契约语义；
//   开：key 由每张牌的 suit+rank 排序拼接，区分花色，修复 memo 串键。
// 注意：开关必须经 solveEndgame 在调用时读 env（模块级 const 会在 import 时定型，
// 同进程切 env 无效），与 A2 的 GD_EG_NODE_BUDGET 跟改同理。
function handKey(hand, suitKey) {
  if (suitKey) {
    return hand
      .map((c) => (c.isJoker ? (c.isBig ? 'BJ' : 'SJ') : c.suit + c.rank))
      .sort()
      .join('|');
  }
  const cnt = new Map();
  for (const c of hand) {
    const k = c.isJoker ? (c.isBig ? 'BJ' : 'SJ') : c.rank;
    cnt.set(k, (cnt.get(k) || 0) + 1);
  }
  return [...cnt.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => k + v).join('');
}

// 精确求「从这手牌出完最少需要几手」（假设始终领出，无待压限制）
function minHands(hand, level, memo, budget, suitKey) {
  if (!hand.length) return 0;
  const key = handKey(hand, suitKey);
  if (memo.has(key)) return memo.get(key);
  // 确定性预算：只看已展开节点数，不看墙上时钟
  if (budget && ++budget.n > budget.max) throw new Error('budget');

  const plays = enumeratePlays(hand, level, null);
  let best = BIG;
  // 大牌型优先（出得多通常手数少），能一手走完直接返回
  const sorted = plays.slice().sort((a, b) => b.cards.length - a.cards.length);
  for (const p of sorted) {
    if (p.cards.length === hand.length) { best = 1; break; }
    const rest = hand.filter((c) => !p.cards.some((x) => x.id === c.id));
    const c = 1 + minHands(rest, level, memo, budget, suitKey);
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
  ENDGAME_STATS.calls++;
  const hand = game.hands[seat];
  if (!hand || hand.length === 0 || hand.length > 8) return null;
  const others = [0, 1, 2, 3].filter((s) => s !== seat);
  if (others.some((s) => (game.hands[s] || []).length > 12)) return null;

  const budget = { n: 0, max: Number(process.env.GD_EG_NODE_BUDGET) || 6000 };
  // C1 花色串键修复开关：默认 0 保留旧口径；GD_ENDGAME_SUIT_KEY=1 启用花色敏感 key。
  const suitKey = process.env.GD_ENDGAME_SUIT_KEY === '1';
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
        const remain = minHands(rest, level, memo, budget, suitKey);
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

  // 窄门：只有「我三手内必走完」时，单方最快出清才等于博弈最优（对手拦不住）。
  // 放宽到 3 是实验值，结果见 bench（2→3 是本次唯一变量）。
  // 依据：bench 31:34 微负、对打持平 67.5%，根因是 minHands 只算单方出清速度。
  let totalHands;
  try {
    totalHands = minHands(hand.slice(), level, new Map(), { n: budget.n, max: budget.max }, suitKey);
  } catch (e) {
    return null;
  }
  if (totalHands > ENDGAME_MAX_HANDS) { ENDGAME_STATS.gateRejected++; return null; }

  ENDGAME_STATS.solved++;
  return {
    cards: best.cards,
    action: 'play',
    source: 'endgame',
    score: bestCost,
  };
}

