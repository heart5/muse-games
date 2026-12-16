// 掼蛋 AI v1 决策层：从 games/guandan/ai.js 逐字节迁出决策部分。
// 客观能力在 foundation/*；RNG 与 CFG 单例在本模块 / foundation/rng.js 唯一。
// 函数体逐字节不变，仅 import 路径与 export 关键字按拆分方案调整。
import { isWild } from '../../rules.js';
import { STYLE_CFG_KNOBS } from '../../capabilities.js';
import { CFG, tierCfg, effectiveCfg, TYPE_HARDNESS, BOMB_TYPES, isBombType, shouldYieldToPartner } from '../shared/decision_base.js';
import { decideMCTS as mctsDecide } from '../shared/mcts.js';
import { normalizeMctsProfile } from '../shared/mcts_profile_schema.js';
import { solveEndgame } from '../../foundation/endgame.js';
import { createBelief, updateBelief, probOpponentCanBeat, likelyHasBomb, makeBeliefWorld, BELIEF_STATS } from '../../foundation/belief.js';
import { rnd, setRng, TIERS } from '../../foundation/rng.js';
import { power, enumeratePlays, estimateHands, fullDeck, playedIds, countBigOutside, countJokersOutside } from '../../foundation/enumeration.js';

// 透传原 ai.js 的公开符号（单例来自 foundation/rng.js，不在本模块另建）
export { setRng, TIERS };

// ── v1 的 MCTS 性格 profile（方案 A · 2026-12-16）─────────────────────
// shared/mcts.js 只保留客观算法；「怎么想、怎么评价」的性格由此表注入。
// 初值逐项等于上移前 shared 的写死值 ⇒ 本轮默认行为逐字节不变。
// v1 与 v2 各持一份独立常量，将来各自调参互不影响（结构分离即解耦）。
export const V1_MCTS_PROFILE = Object.freeze({
  payoff: Object.freeze({
    rankFirst: 100,        // 我方一游 = 赢
    rankSecond: 60,        // 名次映射基数：best<opp 时 60 - best*5
    rankLose: -60,         // 名次映射基数：best>opp 时 -60 + best*5
    oppFinish: -100,       // 对方先走完而我未走完 = 输
    rankStep: 5,           // 名次每级的增减量
    handDiffWeight: 0.25,  // (对手手数 - 我方最快手数) × 该权重
  }),
  rolloutPolicy: 'tier2',  // rollout 用 tier2 模拟对手
  blockOppLeftMax: 3,      // 硬规则：对手剩 ≤3 张能压则必压
  topK: 5,                 // 候选 topK 默认（启发式种子 + 张数补位）
});

/**
 * 解析 env 的 profile 覆盖（profile 调参底盘 · 2026-12-16）。
 * 铁律：env 无 GD_MCTS_PROFILE_V1 → 返回冻结 V1_MCTS_PROFILE 同一对象（默认逐字节等价）；
 *       env 有该键 → JSON.parse（失败只 warn、不崩、回默认），再经 schema 归一化
 *       （只覆盖合法键，非法键/非法值逐项回退 V1 默认值，非法值不得进入 rollout/payoff）。
 * @param {object} [env] 可注入的环境对象（测试用）；默认 process.env
 * @returns {object} 归一化后的 profile（合法覆盖生效 / 默认恒等）
 */
export function resolveV1Profile(env = process.env) {
  const raw = env.GD_MCTS_PROFILE_V1;
  if (raw === undefined) return V1_MCTS_PROFILE;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    console.warn('resolveV1Profile: GD_MCTS_PROFILE_V1 非法 JSON，回退默认', e.message);
    return V1_MCTS_PROFILE;
  }
  return normalizeMctsProfile(parsed, V1_MCTS_PROFILE);
}

// ── 五档配置 ────────────────────────────────────────────────
// level 越小越弱。每档在「搜索宽度 / 记牌 / 配合 / 随机性」上递进。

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
  // L1 修复（首调不重复扣牌）：createBelief 已按当前手牌建粒子，
  // 并已从 history 扣除所有已出牌来构造未知池。若这里再从 hist.length-1
  // 开始喂，会把最后一手重复扣一遍（实测粒子 27→26、权重和 144.33）。
  // 首次同步直接从 hist.length 起：只处理创建之后新产生的动作。
  if (entry.seq < 0) entry.seq = hist.length;
  if (entry.seq >= hist.length) return;
  for (let i = entry.seq; i < hist.length; i++) {
    const h = hist[i];
    if (!h) continue;
    if (h.action !== 'play' && h.action !== 'pass') continue;
    // prevInfo：优先用该条历史自带快照（infoAtPass / prevInfo），
    // 避免 pass 时用当前 game.lastPlay 而误判「能压不压」（实测历史里 pass
    // 前是单张 3/power1，喂进去却是 power14）。game.js 不存该字段时降级为
    // 「本条 play 自身之前的最后一条 play 的 info」，但仍以当前 lastPlay 兜底。
    let prevInfo = h.prevInfo ?? h.infoAtPass ?? null;
    if (!prevInfo && h.action === 'pass') {
      // 向前找该 pass 当时最近的一手 play（不修改 game.js，纯回放）
      for (let j = i - 1; j >= 0; j--) {
        if (hist[j]?.action === 'play' && hist[j].info) { prevInfo = hist[j].info; break; }
      }
    }
    try {
      // cards 用历史快照；updateBelief 内部以 game.hands[seat].length 为守恒锚点，
      // 不依赖调用方传入的当前手牌（见 belief.js updateBelief ⑤ 自检）。
      updateBelief(entry.belief, game, {
        seat: h.seat, action: h.action, cards: h.cards, info: h.info,
        prevInfo, infoAtPass: prevInfo,
      });
    } catch (e) {
      // 信念只是辅助信号，任何异常都降级为中性，绝不打断决策
      entry.belief.degraded = true;
      BELIEF_STATS.degradedFlags++;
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
    // 2026-12-11 路线 a：MCTS 上移共享积木，启发式策略改为注入。
    // v1 注入自己的 decide/decideWithCfg（即原先 ai_mcts 直接 import 的两个函数），
    // 行为与注入前逐字一致；v2 将来只需注入自己的启发式底座即可复用同一套 MCTS。
    const opts = { worlds: cfg.mctsWorlds, timeBudgetMs: cfg.mctsBudget, seed: (game.seed || 0) + seat * 7919,
      brainTier, seedCfg, styleKnobs,
      // 能力层解耦：队友让权硬规则由引擎注入（v1 口径），MCTS 不再 reverse-import decision_base。
      policy: { decide, decideWithCfg, shouldYield: shouldYieldToPartner },
      profile: resolveV1Profile() };
    // 2026-12-13 A 方案：共享默认 maxSteps 已由 80→40。v1 专属旋钮用于验证 v1 是否同样受益：
    // 默认未设 → 不写 opts.maxSteps，走共享默认 40（零变化）；off 臂设 80 复现旧行为。
    const v1Steps = Number(process.env.GD_V1_MAXSTEPS);
    if (Number.isInteger(v1Steps) && v1Steps > 0) opts.maxSteps = v1Steps;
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
export { CFG, shouldYieldToPartner };
