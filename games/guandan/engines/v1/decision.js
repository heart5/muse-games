// 掼蛋 AI v1 决策层：从 games/guandan/ai.js 逐字节迁出决策部分。
// 客观能力在 foundation/*；RNG 与 CFG 单例在本模块 / foundation/rng.js 唯一。
// 函数体逐字节不变，仅 import 路径与 export 关键字按拆分方案调整。
import { isWild } from '../../rules.js';
import { STYLE_CFG_KNOBS } from '../../capabilities.js';
import { decideMCTS as mctsDecide } from './ai_mcts.js';
import { solveEndgame } from '../../foundation/endgame.js';
import { createBelief, updateBelief, probOpponentCanBeat, likelyHasBomb, makeBeliefWorld } from '../../foundation/belief.js';
import { rnd, setRng, TIERS } from '../../foundation/rng.js';
import { power, enumeratePlays, estimateHands, fullDeck, playedIds, countBigOutside, countJokersOutside } from '../../foundation/enumeration.js';

// 透传原 ai.js 的公开符号（单例来自 foundation/rng.js，不在本模块另建）
export { setRng, TIERS };

// ── 五档配置 ────────────────────────────────────────────────
// level 越小越弱。每档在「搜索宽度 / 记牌 / 配合 / 随机性」上递进。

const CFG = {
  // 设计原则（依据实测）：
  //   · 弱档 = 信息少 + 随机性大；强档 = 多一项能力，而不是靠调参
  //   · 实测负收益、已删除的做法：用记牌「加分/扣分」、残局「留必胜手收口」、重省牌纪律
  //   · noise 是分数扰动幅度（±30×noise 分）
  1: { mode: 'naive',  noise: 0.60, decomp: false, teamplay: false, endgame: false, countCards: false, blockAt: 0, bombFloor: 0.10, bombGuard: false, tieEps: 0,  thrift: 0 },
  // tier2 bombFloor 0.45→0.8：任务⑦报告 P1-stage1b-bombfloor-verify + McNemar 16:1 p<0.05 + A/B tier2/v2 400对=46.9%[43.4,50.3] 强度中性；-46% suggestPlayFail_aggressive 弱点
  2: { mode: 'simple', noise: 0.30, decomp: false, teamplay: true,  endgame: false, countCards: false, blockAt: 0, bombFloor: 0.80, bombGuard: true,  tieEps: 0,  thrift: 0 },
  3: { mode: 'decomp', noise: 0.16, decomp: true,  teamplay: true,  endgame: true,  countCards: false, blockAt: 3, bombFloor: 0.65, bombGuard: true,  tieEps: 0,  thrift: 0 },
  4: { mode: 'decomp', noise: 0.08, decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 4, bombFloor: 0.80, bombGuard: true,  tieEps: 8,  thrift: 0, singleDigest: 6, mcts: true, mctsWorlds: 25, mctsBudget: 80, belief: false }, // 高手：MCTS 均匀采样（原基线）
  5: { mode: 'decomp', noise: 0,    decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 5, bombFloor: 0.50, bombGuard: true,  tieEps: 12, thrift: 0.2, singleDigest: 6, mcts: true, mctsWorlds: 25, mctsBudget: 80, belief: true }, // 大师：MCTS + 信念世界采样
};

// 牌型的「难压程度」：越难被压，领出时越有价值
const TYPE_HARDNESS = {
  plate: 5, consecutive_pairs: 4, straight: 3, triple: 2, pair: 1, single: 0,
};

function tierCfg(tier) {
  const t = typeof tier === 'number' ? tier : Number(tier) || 2;
  return CFG[Math.max(1, Math.min(5, Math.floor(t)))] || CFG[2];
}

// ── L1-2：本次决策的有效配置（局部覆盖，不改全局 CFG）──────────
// 风格轴 STYLE_KNOBS 里除 topNext 外，每个键在 CFG 里都有同名字段。
// 「本次决策有效配置」= 档位 CFG 的浅拷贝 + 覆盖集里出现的键原值替换；
// 键不出现 = 沿用档位值（balanced = {} ⇒ 恒等）。
// 覆盖只活在这一次 decide 调用的局部 cfg 里，全局 CFG 永不改动。
// 已接入 CFG 的旋钮清单来自 capabilities.js（单一真源），不再本地硬编码。
const STYLE_DEBUG = process.env.GD_STYLE_DEBUG === '1';
function effectiveCfg(tier, styleKnobs) {
  const base = tierCfg(tier);
  if (!styleKnobs || typeof styleKnobs !== 'object') return base;
  const cfg = { ...base };
  for (const k of Object.keys(styleKnobs)) {
    if (k === 'topNext') {
      // CFG 无对应键：本步只忽略并记 debug，不接决策（L1-4 再校准）。
      if (STYLE_DEBUG) console.warn(`[style] topNext 忽略：CFG 无对应键（本次决策不影响）`);
      continue;
    }
    if (!STYLE_CFG_KNOBS.includes(k)) {
      if (STYLE_DEBUG) console.warn(`[style] 未知旋钮 ${k} 忽略`);
      continue;
    }
    cfg[k] = styleKnobs[k]; // bool / 数值原样替换，不插值
  }
  // bombGuard 联动：blockAt>0 时 bombGuard=true（沿用 CFG 既有语义）。
  // 无论 blockAt 来自档位还是覆盖，只要最终 >0 就强制开守卫。
  if (cfg.blockAt > 0) cfg.bombGuard = true;
  return cfg;
}
// ── 信念推断：粒子滤波记牌（tier>=4）────────────────────────
// 与 countCards 的区别：countCards 只数「外面还剩几张大牌」，
// 信念给出的是「某个对手手里可能存在什么」的分布。
// 实测预测对手能否压住 68.2%（多数类基线 54.0%，+14.2 点），单步 update 0.058ms。

const BELIEF_KEY = '__guandanBelief';
// 信念采样替代 MCTS 均匀采样的残局闸门：自己手牌 ≤14 张（已打出 ≥13 张）
// 见 decide() 里的说明——开局无观测时信念有偏，必须等观测积累后才用。
// 实测：全程启用 45.0%，残局启用 70.0%（基线 67.5%），前置否决 67.5% 无效。
// 只按「自己手牌」判，不看对手张数——过早按对手张数放开门控已验证无收益。
const BELIEF_MCTS_HAND_MAX = 14;

// 一局一份，挂在 game 对象上随对局生命周期回收
function getOrCreateBelief(game, seat) {
  if (!game) return null;
  let store = game[BELIEF_KEY];
  if (!store || store.handCount === undefined) {
    store = game[BELIEF_KEY] = { seats: {}, seenSeq: {}, handCount: (game.hands[seat] || []).length };
  }
  let b = store.seats[seat];
  // 首次创建，或手牌数量回升（说明这是新一局，game 被复用了）→ 重建
  if (!b || (game.hands[seat] || []).length > b.startCount) {
    b = store.seats[seat] = { belief: createBelief(game, seat, { seed: (game.seed || 1) * 31 + seat }), startCount: (game.hands[seat] || []).length, seq: -1 };
  }
  return b;
}

// 把自上次调用以来新产生的历史动作喂给信念
function syncBelief(entry, game, seat) {
  if (!entry || !entry.belief) return;
  const hist = game.history || [];
  if (entry.seq < 0) entry.seq = Math.max(0, hist.length - 1);
  if (entry.seq >= hist.length) return;
  for (let i = entry.seq; i < hist.length; i++) {
    const h = hist[i];
    if (!h) continue;
    if (h.action !== 'play' && h.action !== 'pass') continue;
    // 自己的出牌也要喂给信念：其他家的粒子需要扣掉这些牌
    // （见 belief.js updateBelief 里「我自己出牌」分支）。过牌不改变任何人手牌，可跳过。
    // prevInfo：这一手之前场上是什么牌型。history 里没存，用「该手自身的上一手」
    // ——对 pass 来说就是当前 lastPlay 的信息（若非同一座），对 play 无意义。
    const prevInfo = h.action === 'pass' && game.lastPlay ? game.lastPlay.info : null;
    try {
      updateBelief(entry.belief, game, { seat: h.seat, action: h.action, cards: h.cards, info: h.info, prevInfo });
    } catch (e) {
      // 信念只是辅助信号，任何异常都降级为中性，绝不打断决策
      entry.belief.degraded = true;
    }
  }
  entry.seq = hist.length;
}

// ── 信念打分 ────────────────────────────────────────────────
// 关键教训（v1 实测 40 局对打台 57.5/32.5/40.0，与不接信念完全一样）：
//   probOpponentCanBeat 在开局恒为 1.0 —— 对手 27 张牌里几乎必然有一手能压单张。
//   likelyHasBomb 在开局恒为 0.86 —— 27 张牌里几乎必然有 4 张同点。
//   拿这两个绝对值去设阈值（<0.2 加分 / >0.6 扣分），所有候选都同分，加成恒定，
//   排序不变 —— 等于没接。
//
// 改法：不再问「能不能」，改问「这手相对其它候选有多难被压」，即**组内归一化**。
//   对全部候选算一遍被压概率，取最高/最低做尺度，信念只负责把候选分出层次。
function beliefPressure(b, game, seat, playList) {
  const level = game.level;
  const opps = [(seat + 1) % 4, (seat + 3) % 4].filter((s) => !game.finishRank[s]);
  if (!opps.length) return null;
  const raw = playList.map((p) => {
    let maxProb = 0;
    for (const o of opps) {
      const pr = probOpponentCanBeat(b, o, p.cards, level);
      if (pr > maxProb) maxProb = pr;
    }
    return maxProb;
  });
  const lo = Math.min(...raw);
  const hi = Math.max(...raw);
  // 组内无区分度（全相等）：信念对这批候选没有信息量，返回 null 让上层跳过
  if (!(hi - lo > 0.02)) return null;
  return { raw, lo, hi };
}

function beliefScore(pressure, idx, game, seat, p, ctx) {
  if (!pressure) return 0;
  const { raw, lo, hi } = pressure;
  const pr = raw[idx];
  // 归一化到 0..1：0 = 这批里最难被压，1 = 最容易
  const rel = (pr - lo) / (hi - lo);
  let delta = 0;

  // ① 领出：越难被压越值得出。区间 ±22，刻意小于手数项（×14）与牌力项。
  if (ctx.isLead && !ctx.isBomb) delta += (0.5 - rel) * 44;

  // ② 跟牌：被炸后牌型越短越亏。用「张数」这个与信念无关的确定量，
  //    不再拿 likelyHasBomb 的绝对值设阈值 —— 开局它恒为 0.86，阈值永远成立。
  if (!ctx.isLead && !ctx.isBomb && p.cards.length <= 2) delta -= 6;

  // ③ 队友快走完：这手队友越容易接，越该让他出，我别抢
  if (ctx.isLead && ctx.partnerCards <= 5 && !ctx.isBomb && p.cards.length <= 2) {
    delta += rel * 8;
  }

  return delta;
}

const BOMB_TYPES = new Set(['bomb', 'four_kings', 'straight_flush']);

function isBombType(t) { return t === 'bomb' || t === 'four_kings' || t === 'straight_flush'; }
/**
 * AI 决策
 * @param {object} game
 * @param {number} seat
 * @param {number|string} tier 1..5
 * @param {object} [styleKnobs] 本次决策的风格旋钮覆盖集（L1-2 生效）。
 *   不传 / {} = 沿用档位 CFG（恒等映射，零行为变化）。
 * @returns {{action:'play'|'pass', cards?:Array}}
 */
export function decide(game, seat, tier = 2, styleKnobs) {
  return decideWithCfg(game, seat, effectiveCfg(tier, styleKnobs), styleKnobs, tier);
}
/**
 * L1-4：以**显式 cfg** 决策（供 MCTS 的候选种子复用启发式打分，而不重新进入 MCTS）。
 * 与 decide 的唯一区别是 cfg 由调用方给出；其余逐行一致。
 * @param {object} game
 * @param {number} seat
 * @param {object} cfg 已解析的完整 CFG（含 mcts 字段，调用方自行决定是否关掉）
 * @param {object} [styleKnobs] 透传给 MCTS 子路径（本函数自身不再重复覆盖）
 * @param {number|string} [tier] 仅当 cfg.mcts 为真时透传 brainTier，保持递归防护
 */
export function decideWithCfg(game, seat, cfg, styleKnobs, tier = 2) {
  // 残局精确求解（tier>=4）：手数≤8 且其余≤12 时试解；明显优于启发式首选才采用
  if (cfg.mcts && cfg.endgame) {
    const eg = solveEndgame(game, seat, game.level);
    if (eg && eg.score >= 2) return { action: eg.action, cards: eg.cards };
  }
  // 信念推断（tier>=4）：粒子滤波记牌，**全程积累观测**。
  // tier4/5 的决策由 MCTS 接管，信念的作用点是给 MCTS 提供世界采样源。
  //
  // ⚠️ 关键教训（实测：全程启用信念采样，tier5 vs tier3 从 67.5% 掉到 45%）：
  //   开局没有任何出牌观测，信念≈均匀分布，却带着「逐家ESS排序分配+补足」的
  //   系统性偏差替换了 MCTS 原本无偏的 unknownPool 采样 —— 搜索稳定收敛到错误结论。
  //   因此只在残局启用：手牌 ≤14（已打出 ≥13 张，信念有观测），
  //   而 ≤8 张的极残局由上面的 solveEndgame 先接管，不冲突。
  //   已打出的牌全程喂给信念，闸门只控制「是否用它采样」，不控制积累。
  const belief = cfg.belief ? getOrCreateBelief(game, seat) : null;
  if (belief) syncBelief(belief, game, seat);
  const beliefUsable = belief
    && (game.hands[seat]?.length ?? 99) <= BELIEF_MCTS_HAND_MAX;
  // 4/5 档走 IS-MCTS（信息集蒙特卡洛），1~3 档保持原启发式作对照
  if (cfg.mcts) {
    // L1-4：候选种子改用本次档位的 cfg（剥掉 mcts，防止 decide → decideMCTS → 种子 → 递归）。
    // 原先硬编码 tier3，丢弃了 tier4/5 自己的 noise/thrift/bombFloor/tieEps。
    // 只影响「候选种子」，rollout 仍固定 tier2 且不接风格（治理 §七 中立性）。
    const brainTier = Math.max(1, Math.min(5, Math.floor(Number(tier) || 2)));
    // A/B 开关（默认开 = 新行为）。GD_SEED_TIER=3 复现 L1-4 之前的候选种子（恒 tier3）。
    // 只供 tools/ab_seedtier.mjs 配对镜像使用；生产不设置该 env，行为不变。
    const seedTierOverride = process.env.GD_SEED_TIER ? Math.max(1, Math.min(5, Number(process.env.GD_SEED_TIER) || 3)) : null;
    const seedCfg = seedTierOverride
      ? { ...(CFG[seedTierOverride] || CFG[3]), mcts: false, mctsWorlds: 0, mctsBudget: 0 }
      : { ...cfg, mcts: false, mctsWorlds: 0, mctsBudget: 0 };
    const opts = { worlds: cfg.mctsWorlds, timeBudgetMs: cfg.mctsBudget, seed: (game.seed || 0) + seat * 7919,
      brainTier, seedCfg, styleKnobs };
    // 残局且信念可用才切换采样源；否则沿用 MCTS 的均匀采样（无偏基线）
    if (beliefUsable) {
      const bw = makeBeliefWorld(belief.belief, game, seat);
      if (bw) opts.beliefWorld = bw;
    }
    const r = mctsDecide(game, seat, opts);
    if (r) return { action: r.action, cards: r.cards };
  }
  const level = game.level;
  const hand = game.hands[seat];
  if (!hand || hand.length === 0) return { action: 'pass' };

  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  const isLead = !prevInfo;
  const plays = enumeratePlays(hand, level, prevInfo);
  if (plays.length === 0) return { action: 'pass' };

  // 一把走完：直接赢
  const finish = plays.filter((p) => p.cards.length === hand.length);
  if (finish.length > 0) return { action: 'play', cards: finish[0].cards };

  // ── 1 档「入门」：只出最小的非炸弹，不炸不配，纯凭直觉
  if (cfg.mode === 'naive') {
    const simple = plays.filter(
      (p) => !['bomb', 'four_kings', 'straight_flush'].includes(p.info.type)
    );
    const pool = simple.length ? simple : plays;
    // 按最大牌力排序，取最小；带随机
    pool.sort((a, b) => {
      const ma = Math.max(...a.cards.map((c) => power(c, level)));
      const mb = Math.max(...b.cards.map((c) => power(c, level)));
      return ma - mb;
    });
    const idx = rnd() < cfg.noise ? Math.floor(rnd() * pool.length) : 0;
    // 只有全是炸弹时才勉强出炸弹
    if (!simple.length && rnd() > 0.5) return { action: 'pass' };
    return { action: 'play', cards: pool[idx].cards };
  }

  const oppSeats = [0, 1, 2, 3].filter((s) => s !== seat && (s + 2) % 4 !== seat);
  const oppMinCount = Math.min(...oppSeats.map((s) => game.hands[s]?.length ?? 99));
  const sumPow = (cards) => cards.reduce((acc, c) => acc + power(c, level), 0);

  // ── 硬规则：致命漏压 ──────────────────────────────────────
  // 实测最大的失分点：对手只剩几张时还在忍让，直接送走一局。
  // 这里不看评分，能压就压（非炸弹优先，最便宜的那手）。
  if (cfg.blockAt && !isLead && oppMinCount <= cfg.blockAt) {
    const plain = plays.filter((p) => !['bomb', 'four_kings', 'straight_flush'].includes(p.info.type));
    const cheapest = (list) => list.slice().sort((a, b) => sumPow(a.cards) - sumPow(b.cards))[0];
    if (plain.length) return { action: 'play', cards: cheapest(plain).cards };
    const bombs = plays.filter((p) => ['bomb', 'four_kings', 'straight_flush'].includes(p.info.type));
    if (bombs.length && (oppMinCount <= 2 || hand.length <= 6)) {
      return { action: 'play', cards: cheapest(bombs).cards };
    }
  }

  const partnerSeat = (seat + 2) % 4;
  const partnerIsLeader = prevInfo && game.lastPlay && game.lastPlay.seat === partnerSeat;
  const partnerCards = game.hands[partnerSeat]?.length ?? 99;
  const myCards = hand.length;

  // 队友让权：统一走 shouldYieldToPartner（绝不炸队友 / 队友安全 / 快走完）
  if (cfg.teamplay && partnerIsLeader) {
    const y = shouldYieldToPartner(game, seat);
    if (y.pass) return { action: 'pass', reason: y.reason };
  }

  // ── 高档位前瞻：出这手之后，我手上还有没有能接住同类牌的牌 ──
  // 只有 4/5 档启用。作用是避免「把唯一的大牌打掉、之后再也接不上」。
  const canFollowAfter = (cardsUsed) => {
    const ids = new Set(cardsUsed.map((c) => c.id));
    const remain = hand.filter((c) => !ids.has(c.id));
    if (remain.length === 0) return 0;
    // 剩牌里最大牌力，作为后续掌控力的粗略度量
    return Math.max(...remain.map((c) => power(c, level)));
  };

  // 信念压力：对全部候选一次性算出「被对手压住的概率」，再组内归一化。
  // 必须在 map 外算：信念只在候选之间做比较，绝对值没有意义（见 beliefScore 注释）。
  // 注意：tier4/5 走 MCTS 时在本函数上游已 return，这段启发式加权实际只对
  // 非 MCTS 路径生效——目前是死代码，保留备将来接入，不要删。
  const pressure = (belief && cfg.belief) ? beliefPressure(belief.belief, game, seat, plays) : null;

  const scored = plays.map((p, pIdx) => {
    const isBomb = p.info.type === 'bomb' || p.info.type === 'four_kings' || p.info.type === 'straight_flush';
    let score = 0;

    // 1) 手数：只有在「确实缩短」时才给奖励
    //    关键：手数本身是绝对值，各候选差异通常为 0，若直接乘大系数
    //    会变成「谁的牌力高谁分高」，反而鼓励甩大牌。
    if (cfg.decomp) {
      const ids = new Set(p.cards.map((c) => c.id));
      const remain = hand.filter((c) => !ids.has(c.id));
      const handsLeft = estimateHands(remain, level);
      const handsNow = estimateHands(hand, level);
      const gain = handsNow - handsLeft - 1;   // 出这手相对「不出」省下的手数
      score += gain * 14;                      // 只有真省手数才加分
      if (handsLeft === 1) score += 40;        // 再一手走完
      if (handsLeft === 0) score += 80;
    }

    // 2) 牌力消耗：尽量少动大牌
    const ps = p.cards.map((c) => power(c, level));
    const avg = ps.reduce((a, b) => a + b, 0) / ps.length;
    const maxP = Math.max(...ps);
    score -= avg * 1.6;
    score -= maxP * 0.9;
    // 领出时主动出大牌是亏的（除非能一手走完），重罚
    if (isLead && cfg.decomp) {
      if (maxP >= 15) score -= 65;           // 级牌/王
      else if (maxP >= 13) score -= 30;      // A/K
    }

    // 3) 张数收益
    score += p.cards.length * (isLead ? 5 : 2.5);

    // 3.2) 消化散牌：优先把「孤立单张」顺出去，别留到残局
    //      实测 AI 每手只减少 0.06 个孤立单张；开启后单张占比 54%→49%
    if (cfg.singleDigest && hand.length > 6) {
      const cntRank = (arr) => {
        const m = new Map();
        for (const c of arr) { if (!c.isJoker) m.set(c.rank, (m.get(c.rank) || 0) + 1); }
        return m;
      };
      const before = cntRank(hand);
      const usedSet = new Set(p.cards.map((c) => c.id));
      const afterM = cntRank(hand.filter((c) => !usedSet.has(c.id)));
      let isoBefore = 0, isoAfter = 0;
      for (const n of before.values()) if (n === 1) isoBefore++;
      for (const n of afterM.values()) if (n === 1) isoAfter++;
      score += (isoBefore - isoAfter) * cfg.singleDigest;
    }

    // 3.5) 省牌纪律（5 档）：同样能压住时，别动用更贵的牌
    //      掼蛋输的多数不是「压不住」，而是「用大牌去压小牌」
    if (cfg.thrift) {
      const sumCards = p.cards.reduce((acc, c) => acc + power(c, level), 0);
      const oppLeft = Math.min(
        game.hands[(seat + 1) % 4]?.length ?? 99,
        game.hands[(seat + 3) % 4]?.length ?? 99
      );
      // 残局就别省了，该用大牌就用
      const endgameNow = oppLeft <= 4 || hand.length <= 8;
      score -= sumCards * cfg.thrift * (endgameNow ? 0.35 : 1);
    }

    // 4) 炸弹：只在真正关键时使用
    if (isBomb) {
      const oppMin = Math.min(
        ...[0, 1, 2, 3].filter((s) => s !== seat && (s + 2) % 4 !== seat)
          .map((s) => game.hands[s]?.length ?? 99)
      );
      const oppAboutToWin = oppMin <= 3;
      score -= 100;                                     // 基础：炸弹出场成本高
      if (oppAboutToWin) score += 230;                  // 必须拦，否则对手就走完
      if (myCards <= 6) score += 110;                   // 自己快走完，用炸弹收口
      if (isLead && !oppAboutToWin && myCards > 8) score -= 120;  // 领先且牌多，别炸
      // 低档随性炸；高档只在上面这些理由成立时才炸
      if (!oppAboutToWin && myCards > 8) {
        score -= (cfg.bombFloor) * 90;
        if (rnd() > cfg.bombFloor) score -= 80;
      }
    }

    // 5) 级牌 / 万能牌：别轻易拆
    const usesWild = p.cards.some((c) => isWild(c, level));
    const usesLevel = p.cards.some((c) => !c.isJoker && c.rank === level);
    if (usesWild) score -= 28;
    if (usesLevel && p.cards.length === 1) score -= 22;

    // 6) 残局：对手快走完时不计代价拦
    if (cfg.endgame) {
      const oppMin = Math.min(
        ...[0, 1, 2, 3].filter((s) => s !== seat && (s + 2) % 4 !== seat).map((s) => game.hands[s]?.length ?? 99)
      );
      if (oppMin <= 2 && !isLead) score += 70;
    }

    // 7) 记牌：只用于「这一手出了会不会浪费」的判断
    //    关键教训：把记牌用来「鼓励出大牌」是负收益（实测降到 38%），
    //    正确用法是判断压牌的必要性，而不是给自己出大牌找理由。
    if (cfg.countCards) {
      const bigLeft = countBigOutside(game, seat, level);
      // 外面大牌还很多：我这手牌压了也会被反压，不值得动大牌
      if (bigLeft >= 6 && maxP >= 15 && !isLead) score -= 30;
      // 外面已无大牌：这一手出去基本能收下牌权（仅在需要抢权时才有意义）
      if (bigLeft === 0 && !isLead && maxP >= 13) score += 12;
    }

    // 8) 队友配合：队友领先时能不压就不压
    if (cfg.teamplay && partnerIsLeader) score -= 45;

    // 9) 领出策略（4 档起）：领出时优先甩「难压」的牌型，保住控制权
    if (isLead && (cfg.mode === 'count' || cfg.mode === 'master')) {
      const hard = TYPE_HARDNESS[p.info.type] ?? 0;
      score += hard * 12;
      // 手里牌型越杂，越该先出掉难处理的组合
      if (p.cards.length >= 5) score += 10;
    }

    // 10) 对手推断（仅 5 档）：对手快走完时，别领他能接的小牌
    if (cfg.mode === 'master' && isLead) {
      const oppMin = Math.min(
        ...[0, 1, 2, 3].filter((s) => s !== seat && (s + 2) % 4 !== seat)
          .map((s) => game.hands[s]?.length ?? 99)
      );
      if (oppMin <= 4) {
        // 对手牌很少，领小牌等于送他走，改用大牌或成手牌压制
        if (p.cards.length === 1 && maxP < 12) score -= 70;
        if (p.cards.length >= 5) score += 25;
      }
    }

    // 11) 队友接风意识（4 档起）：队友牌少时，出小牌让他压
    if (cfg.teamplay && isLead && partnerCards <= 4 && !isBomb) {
      if (maxP <= 10) score += 35;
    }

    // 14) 信念加权（4 档起）：用粒子滤波估计「对手能不能压住这手」
    //     幅度刻意保守（±25），不许盖过 1) 手数和 2) 牌力这两个主信号。
    if (belief && cfg.belief) {
      score += beliefScore(pressure, pIdx, game, seat, p, { isLead, isBomb, partnerCards });
    }

    // 12) 前瞻：打完之后还有没有掌控力（4 档起）
    if (cfg.mode === 'count' || cfg.mode === 'master') {
      const followPower = canFollowAfter(p.cards);
      // 用完最后一张大牌却没能走完 → 之后被动挨打
      if (followPower < 12 && hand.length - p.cards.length > 4) score -= 40;
      // 打完仍留着大牌 → 后续还能抢回牌权
      if (followPower >= 15) score += 18;
    }

    // 13) 随机扰动：低档次更随意
    score += (rnd() - 0.5) * 60 * cfg.noise;

    return { ...p, score };
  });

  scored.sort((a, b) => b.score - a.score);
  let best = scored[0];

  // ── 炸弹守卫：有替代方案时不用炸弹 ──────────────────────────
  // 实测炸弹浪费率 AI 28.6% vs 真人 13.5%，典型是「拿四张炸弹去炸一张 8」。
  if (cfg.bombGuard && ['bomb', 'four_kings', 'straight_flush'].includes(best.info.type)) {
    const oppMin2 = Math.min(...[0, 1, 2, 3].filter((s) => s !== seat && (s + 2) % 4 !== seat)
      .map((s) => game.hands[s]?.length ?? 99));
    const justified = oppMin2 <= 3 || hand.length <= 6;
    if (!justified && !isLead) {
      const alt = scored.find((x) => !['bomb', 'four_kings', 'straight_flush'].includes(x.info.type));
      if (alt) best = alt;
    }
  }

  // ── 记牌只做平手择优：同样便宜、分数接近时，先出外面压不住的 ──
  if (cfg.countCards && cfg.tieEps > 0) {
    const near = scored.filter((x) => best.score - x.score <= cfg.tieEps
      && !['bomb', 'four_kings', 'straight_flush'].includes(x.info.type));
    if (near.length > 1) {
      const dangerOf = (p) => {
        const need = p.info.type === 'single' ? 1 : p.info.type === 'pair' ? 2 : p.info.type === 'triple' ? 3 : 0;
        if (!need) return 0.5;
        const gone = new Set();
        for (const h of game.history || []) if (h?.action === 'play' && Array.isArray(h.cards)) for (const c of h.cards) gone.add(c.id);
        const mine = new Set(hand.map((c) => c.id));
        let higher = 0;
        for (const c of fullDeck()) {
          if (gone.has(c.id) || mine.has(c.id)) continue;
          if (power(c, level) > p.info.power) higher++;
        }
        return Math.min(1, higher / (need * 3));
      };
      near.sort((a, b) => dangerOf(a) - dangerOf(b) || b.score - a.score);
      best = near[0];
    }
  }

  // 炸弹兜底拦截：没有充分理由就不炸
  if (isBombType(best.info.type) && !isLead) {
    const oppMin = Math.min(
      ...[0, 1, 2, 3].filter((s) => s !== seat && (s + 2) % 4 !== seat)
        .map((s) => game.hands[s]?.length ?? 99)
    );
    const justified = myCards <= 6 || oppMin <= 3;
    if (!justified) {
      // 高档几乎不浪费炸弹；低档反而更随意（水平差距的一部分）
      const keepRate = cfg.bombFloor;             // 高档=0.85 → 85% 概率留着
      if (rnd() < keepRate) return { action: 'pass' };
    }
  }

  // 弱档：如果这手会拆掉大牌且局面还早，考虑过
  if (!isLead && cfg.noise > 0.25) {
    const big = best.cards.some((c) => power(c, level) >= 15);
    if (big && hand.length > 12 && rnd() < 0.35 * cfg.noise) return { action: 'pass' };
  }

  return { action: 'play', cards: best.cards };
}
// 兼容旧调用：把风格名映射到档位
/**
 * 队友让权判定（统一口径，2026-12-03）。
 * 背景：三层引擎原先各用「队友手牌 <= 5/6 才让」的粗糙阈值，导致
 * 每局平均 4 次同队互压，甚至出现「用炸弹炸队友的顺子」。
 *
 * 三条硬规则（任一命中即让过）：
 *   P1 绝不炸队友：队友持有当前最大牌时，炸弹一律不出（除非能一把走完）；
 *   P2 队友安全时让权：场上对手最少手牌 >= 队友手牌，队友没有被打压的风险；
 *   P3 队友快走完：队友手牌 <= 5 张（原有规则，保留）。
 *
 * @returns {{pass: boolean, reason?: string}}
 */
export function shouldYieldToPartner(game, seat, playCards = null) {
  const partner = (seat + 2) % 4;
  const lp = game.lastPlay;
  if (!lp || lp.seat !== partner) return { pass: false };   // 不是队友的牌面，不适用
  const partnerHand = (game.hands[partner] || []).length;
  const myHand = (game.hands[seat] || []).length;
  // 精准识别炸弹：优先看牌型 info.type；无 info 时按「同点数 4 张及以上」判断，
  // 不能用「张数 >= 4」——顺子/钢板/连对也会超过 4 张，会被误判。
  const playsBomb = (() => {
    if (!Array.isArray(playCards) || playCards.length < 4) return false;
    if (playCards.info && playCards.info.type) return BOMB_TYPES.has(playCards.info.type);
    const real = playCards.filter((c) => !(c.suit === '♥' && String(c.rank) === String(game.level)));
    const ranks = new Set(real.map((c) => String(c.rank)));
    return ranks.size === 1 && playCards.length >= 4;   // 四张及以上同点数
  });

  // P0 能一把走完 → 通常不让（但要区分：抢走队友的牌权可能不划算）
  //   掼蛋按队伍升级：自己头游 + 队友二游 = 升 3 级，与「队友头游 + 自己二游」相同。
  //   因此当队友已经领先（我压过去也拿不到更好的名次收益）时，用炸弹抢这一手是纯浪费。
  if (Array.isArray(playCards) && playCards.length === myHand && myHand > 0) {
    const isBombFinish = myHand >= 4;
    // 队友当前是最大牌且手牌不多 → 让他走，我保住炸弹
    if (isBombFinish && partnerHand <= myHand) return { pass: true, reason: '留炸弹，让队友走' };
    return { pass: false };
  }

  // P1 绝不炸队友（例外：对手已到「走牌警戒线」，宁可炸队友也不能放对手走）
  if (playsBomb) {
    const opps1 = [(seat + 1) % 4, (seat + 3) % 4];
    const oppMin1 = Math.min(...opps1.map((s) => (game.hands[s] || []).length));
    if (oppMin1 <= 2) return { pass: false };   // 对手 1~2 张：必须拦
    return { pass: true, reason: '不炸队友' };
  }

  // P2 队友安全：对手最少手牌 >= 队友手牌 → 队友目前最大没人能压，让
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const oppMin = Math.min(...opps.map((s) => (game.hands[s] || []).length));
  if (oppMin <= 2) return { pass: false };      // 对手 1~2 张：任何时候都要压
  if (oppMin >= partnerHand) {
    return { pass: true, reason: '队友领先且安全' };
  }

  // P3 队友快走完
  if (partnerHand <= 5) {
    return { pass: true, reason: '队友快走完' };
  }

  return { pass: false };
}

export function styleToTier(style) {
  if (typeof style === 'number') return Math.max(1, Math.min(5, style));
  switch (String(style)) {
    case 'aggressive': return 3;
    case 'conservative': return 2;
    case 'balanced': return 3;
    default: return 2;
  }
}
export { CFG };
