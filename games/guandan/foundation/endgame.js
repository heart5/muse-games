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
// 节点预算（确定性替代 Date.now() 超时）：minHands/duelRec 每展开一个记忆化新节点计 1。
// 标定：残局求解本身在小算子空间内，6000 节点单次 ≈0~35ms（实测 >50ms 的端点
// 全部来自 MCTS rollout，不是这里）。超限抛 'budget' 由调用方按原语义降级为 null
// （回退启发式）。可用 GD_EG_NODE_BUDGET 覆盖（仅测试/调参用）。
// A2 跟改：预算在 solveEndgame()/solveEndgame2() 调用时读 env（原模块级 const 在
// import 时定型，同进程切 env 无效）；**固定节点预算算法不变**，确定性口径保持。
// 窄门：只有「我 N 手内必走完」才用单方出清结果。
// 2 → 3 是本次实验变量；bench 与对打都要验，别先改更宽。
const ENDGAME_MAX_HANDS = 3;

// 调试统计（只读，不影响任何决策逻辑与返回值）：
// 记录 solveEndgame 被调用 / 因 totalHands 超窄门被拒 / 实际给出解的次数。
// bench 结尾打印，用来判断放宽窄门是否真正扩大了触发面。
export const ENDGAME_STATS = { calls: 0, gateRejected: 0, solved: 0 };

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
function minHands(hand, level, memo, budget) {
  if (!hand.length) return 0;
  const key = handKey(hand);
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
    const c = 1 + minHands(rest, level, memo, budget);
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
        const remain = minHands(rest, level, memo, budget);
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
    totalHands = minHands(hand.slice(), level, new Map(), { n: budget.n, max: budget.max });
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

// ══════════════════════════════════════════════════════════════
// 阶段 A：双方对抗求解器 solveEndgame2
//
// 与旧 solveEndgame（对照组，保留不动）的区别：
//   旧：只算「我最快几手出完」——单方出清，不理对手。
//   新：我出 → 对手接 → 我再出 → 对手再接，深度 4。
//   打分 = 对手最慢出完手数 − 我最快出完手数（我快他慢为正）。
//
// 约束（照做，勿「优化」）：
//   A) 对手分支不是出最大牌。悲观假设「对手甩大牌」会让它更快出完、搜索过度悲观。
//      真正要问的是「对手能不能接住我这一手」——枚举它能压的全部牌，
//      取让它自己最慢出完的那一手（对手也在拖，符合真实博弈）。
//   B) value = theirs - mine（我快他慢才为正）。
//   C) 三个对手用同一个「最慢值」代表分支，不做 3 家独立展开（否则 3^depth 爆炸）。
//      等价于假设三家水平一致，取最坏那个。
//   D) 深度上限 DEPTH = 4，预算超限 → 返回 null 回退启发式（L0 时钟修复：改为节点预算）。
//   E) 窄门不变：我 ≤8、其余 ≤12。
//   F) 阶段 A 不接信念；函数签名预留 worlds 参数，默认 1，暂不实现。
//      对手手牌按「已知」处理（作弊下界），先验证「理想信息下双方模型能否赢过单方」。
// ══════════════════════════════════════════════════════════════

const EG2_DEPTH = 4;

// §27 C1 只读调试统计：不参与决策、不改返回值，供 bench 观测触发率/耗时/value。
// ⚠️ 只读统计，**绝不参与决策**。maxMs 若被任何分支读取，就会变成时钟输入。
export const EG2_STATS = { calls: 0, solved: 0, valueSum: 0, maxMs: 0 };
export function __resetEG2Stats() {
  EG2_STATS.calls = 0; EG2_STATS.solved = 0; EG2_STATS.valueSum = 0; EG2_STATS.maxMs = 0;
}

/**
 * 对手「最慢出完」的近似：在它能压住 prevInfo 的所有牌里，
 * 选让我方优势最大的一手 —— 即对手出完后，剩余手数最多的那手。
 * 若完全压不住（必须过），返回 null —— 对手被卡住，对我最有利。
 *
 * 注意：这是「一步 + minHands 下界」的近似，不做对手的递归最优（那是 3^depth）。
 * @returns {{cards:Array, cost:number}|null}
 */
function slowestOpponentReply(hand, level, prevInfo, memo, budget) {
  if (!hand || !hand.length) return null;
  const plays = enumeratePlays(hand, level, prevInfo);
  if (!plays.length) return null;
  let worst = null;   // 对手剩余手数最多 = 它出得最慢 = 对我最好
  for (const p of plays) {
    const rest = hand.filter((c) => !p.cards.some((x) => x.id === c.id));
    let remain;
    if (!rest.length) {
      remain = 0;
    } else {
      remain = minHands(rest, level, memo, budget);
      if (remain >= BIG) remain = BIG;
    }
    // 对手这一手把自己出完（remain=0）反而最差（对手最快出完 = 对我最不利），
    // 所以取 remain 最大者作为「对手最慢」的那一手。
    if (!worst || remain > worst.remain) worst = { cards: p.cards, remain };
  }
  if (!worst) return null;
  return { cards: worst.cards, cost: worst.remain >= BIG ? BIG : 1 + worst.remain };
}

/**
 * 双方对抗递归（深度上限 EG2_DEPTH）。
 * 返回 { mine, theirs }：
 *   mine    = 我从当前手牌出完的最少手数（含本手）
 *   theirs  = 对手在我出这一手后、最慢出完的手数（代表分支，约束 C）
 * @param {Array} myHand 我的剩余手牌（假设我始终能领出/或跟 prevInfo）
 */
function duelRec(myHand, oppHands, level, prevInfo, depth, memo, budget) {
  if (!myHand.length) return { mine: 0, theirs: 0 };
  if (depth <= 0) {
    // 深度耗尽：用下界估计收尾，不再展开
    let mine = minHands(myHand, level, memo, budget);
    if (mine >= BIG) mine = BIG;
    let theirs = 0;
    for (const oh of oppHands) {
      const t = minHands(oh, level, memo, budget);
      if (t >= BIG) t = BIG;
      if (t > theirs) theirs = t;   // 约束 C：取三家最慢的那个作代表
    }
    return { mine, theirs };
  }

  const plays = enumeratePlays(myHand, level, prevInfo);
  if (!plays.length) return { mine: BIG, theirs: 0 };

  let best = null;   // { mine, theirs, value, cards }
  for (const p of plays) {
    const rest = myHand.filter((c) => !p.cards.some((x) => x.id === c.id));

    // 对手代表分支（约束 A/C）：三家各自找「最慢接法」，取其中出得最慢的作为代表。
    // 若某家压不住（null）→ 它过牌，视为 ∞ 慢（对我最有利），不参与取最慢。
    let repTheirs = 0;          // 对手最慢出完手数
    let nextOpp = oppHands;
    for (const oh of oppHands) {
      const reply = slowestOpponentReply(oh, level, p.info, memo, budget);
      if (!reply) continue;      // 压不住 → 过，忽略
      if (reply.cost > repTheirs) repTheirs = reply.cost;
      // 用该对手出完 reply 后的手牌继续下一层（只保留一家作代表，避免 3^depth 爆炸）
      if (reply.cost >= repTheirs) {
        const used = new Set(reply.cards.map((c) => c.id));
        nextOpp = [oh.filter((c) => !used.has(c.id))];
      }
    }
    // 代表分支只有一家继续展开（约束 C）
    const nxt = duelRec(rest, nextOpp, level, null, depth - 1, memo, budget);
    const mineTotal = 1 + nxt.mine;
    const theirsTotal = repTheirs + nxt.theirs;
    const value = theirsTotal - mineTotal;   // 约束 B：我快他慢才为正

    if (!best || value > best.value
        || (value === best.value && best.cards && p.cards.length > best.cards.length)) {
      best = { mine: mineTotal, theirs: theirsTotal, value, cards: p.cards };
    }
  }
  if (!best) return { mine: BIG, theirs: 0 };
  return { mine: best.mine, theirs: best.theirs, cards: best.cards, value: best.value };
}

/**
 * 阶段 A 双方对抗求解器。前提不满足 / 超时 → null（回退启发式）。
 * @param {object} game
 * @param {number} seat
 * @param {string} level
 * @param {number} [worlds=1] 预留：阶段 B 用信念世界替换对手快照，阶段 A 不实现
 * @returns {{cards, action:'play', source:'endgame2', score}|null}
 */
// 状态：阶段 A 实测负收益（bench 28/50 vs 旧版 31/50），已从 decide() 摘除。
// 保留作对照，勿在未重新设计前重新接入。
export function solveEndgame2(game, seat, level, worlds = 1) {
  const hand = game.hands[seat];
  if (!hand || hand.length === 0 || hand.length > 8) return null;
  const others = [0, 1, 2, 3].filter((s) => s !== seat && !game.finishRank?.[s]);
  if (!others.length) return null;
  if (others.some((s) => (game.hands[s] || []).length > 12)) return null;

  const budget = { n: 0, max: Number(process.env.GD_EG_NODE_BUDGET) || 6000 };
  const prevInfo = game.lastPlay && game.lastPlaySeat !== seat ? game.lastPlay.info : null;
  const plays = enumeratePlays(hand, level, prevInfo);
  if (plays.length <= 1) return null;

  // 阶段 A：对手手牌按「已知」处理（作弊下界），worlds 参数预留给阶段 B 接信念。
  const oppHands = others.map((s) => (game.hands[s] || []).slice());

  const memo = new Map();
  const t0 = Date.now();
  EG2_STATS.calls++;
  try {
    const r = duelRec(hand.slice(), oppHands, level, prevInfo, EG2_DEPTH, memo, budget);
    if (!r || !r.cards || r.mine >= BIG) return null;
    const ms = Date.now() - t0;
    EG2_STATS.solved++;
    EG2_STATS.valueSum += r.value;
    if (ms > EG2_STATS.maxMs) EG2_STATS.maxMs = ms;
    return {
      cards: r.cards,
      action: 'play',
      source: 'endgame2',
      score: r.value,
    };
  } catch (e) {
    return null;   // 超时宁可回退
  }
}
