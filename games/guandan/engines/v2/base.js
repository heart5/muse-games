// v2「谋定」自有启发式底座（路线 a · 方案 β）
//
// ── 定位 ────────────────────────────────────────────────────────────
// 本模块给 v2 一个**不依赖 v1 任何代码**的决策核心，用于：
//   1. v2 自己的出牌决策（彻底取代 engines/v1/compat.js 的 fallbackDecide）；
//   2. 作为共享 MCTS（engines/shared/mcts.js）的策略注入源
//      （policy: { decide, decideWithCfg }），使 v2 能用同一套搜索而不依赖 v1。
//
// ── 与 v1 的根本差别（方案 β：只移植骨架，不移植量纲）──────────────
// v1 的 decideWithCfg（约 336 行）里只有约 24 行是通用骨架，112 行是历史 A/B 拟合出的
// 相对权重与阈值，外加 24 个无记录的魔法数字与 5 处隐含陷阱（见
// reports/v2-base-eval-1211.md）。本模块：
//   · 移植骨架：一把走完、手数增益符号、残局不省牌、平手择优；
//   · **不移植** v1 的牌力减项/张数加项量纲（power 2~17 × 手数 0~14 单位不同，
//     直接搬会把 v1「甩大牌」偏好带进 v2）；
//   · **不移植** v1 的炸弹数值（-100/+230…），改用 tempo.js 的「是否省手数」判据；
//   · 牌力一律经 evaluation / enumeration 的语义接口，**不内联牌力字面量**（铁律 12）；
//   · 队友让权自己判定炸弹，不复用 decision_base 里 playsBomb 恒 truthy 的缺陷。
//
// ── 依赖方向（单向，无环，零 v1 引用）────────────────────────────────
//   foundation/{enumeration,endgame} ← evaluation ← v2/{situ,tempo} ← 本模块 ← v2.js
import { power, enumeratePlays, estimateHands } from '../../foundation/enumeration.js';
import { rnd } from '../../foundation/rng.js';
import { isWild } from '../../rules.js';
import { CFG, tierCfg, effectiveCfg } from './cfg.js';
// 客观牌型属性 + v1 让权口径已全量快照到 v2/objective.js（2026-12-14 彻底解耦）：
// v2 生产源码对 shared/decision_base.js 零 import，该文件变为 v1 独占。
// 2026-12-14 A/B 判负退役：切 shouldYieldToPartnerV2 等同 fix-yield-bomb 负向方向，
// 故 MCTS 让权维持 v1 口径（「队友领出永远 pass」是有益配合），flag 已删。
import { TYPE_HARDNESS, isBombType, shouldYieldToPartner } from './objective.js';
// 共享 MCTS 积木（engines/shared/mcts.js，零 v1 依赖）：v2 注入自有策略即可复用搜索。
import { decideMCTS } from '../shared/mcts.js';
import { normalizeMctsProfile } from '../shared/mcts_profile_schema.js';

// ── v2 的 MCTS 性格 profile（方案 A · 2026-12-16）─────────────────────
// shared/mcts.js 只保留客观算法；「怎么想、怎么评价」的性格由此表注入。
// 初值逐项等于上移前 shared 的写死值 ⇒ 本轮默认行为逐字节不变。
// 与 v1 的 V1_MCTS_PROFILE 结构分离、各自独立；本轮二者取值相同，
// 将来 v1/v2 各自调参互不影响（v3 走 Python，不受影响）。
export const V2_MCTS_PROFILE = Object.freeze({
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
 * 铁律：env 无 GD_MCTS_PROFILE_V2 → 返回冻结 V2_MCTS_PROFILE 同一对象（默认逐字节等价）；
 *       env 有该键 → JSON.parse（失败只 warn、不崩、回默认），再经 schema 归一化
 *       （只覆盖合法键，非法键/非法值逐项回退 V2 默认值，非法值不得进入 rollout/payoff）。
 * @param {object} [env] 可注入的环境对象（测试用）；默认 process.env
 * @returns {object} 归一化后的 profile（合法覆盖生效 / 默认恒等）
 */
export function resolveV2Profile(env = process.env) {
  const raw = env.GD_MCTS_PROFILE_V2;
  if (raw === undefined) return V2_MCTS_PROFILE;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    console.warn('resolveV2Profile: GD_MCTS_PROFILE_V2 非法 JSON，回退默认', e.message);
    return V2_MCTS_PROFILE;
  }
  return normalizeMctsProfile(parsed, V2_MCTS_PROFILE);
}

// ── 语义判定：用语义函数替代 v1 内联的 `>= 15` / `>= 13`（铁律 12）────
// v1 在 decision.js:289/290/364/366/410/473 六处以数字阈值区分「级牌/王」与「A/K」；
// 这里改为语义判定，含义不变但不内联牌力数值。
const isLevelOrJoker = (c, level) => !!c.isJoker || String(c.rank) === String(level);
// 高牌 = A/K（顺子自然序的顶端两张），用 naturalValue 判定而非内联牌力数值。
const isHighCard = (c) => {
  if (c.isJoker) return false;
  const nv = c.rank;
  return nv === 'A' || nv === 'K';
};

const sameTeam = (a, b) => (a + b) % 2 === 0;
const oppSeatsOf = (seat) => [(seat + 1) % 4, (seat + 3) % 4];

function oppMinCount(game, seat) {
  const opps = oppSeatsOf(seat);
  return Math.min(...opps.map((s) => (game.hands[s] || []).length));
}

function sumPower(cards, level) {
  return cards.reduce((acc, c) => acc + power(c, level), 0);
}

/**
 * 「队友领出、我要不要让」——v2 自有判定（不复用 v1 缺陷）。
 * 与 v1 decision_base.shouldYieldToPartner 的差异：v1 因 playsBomb 恒 truthy，
 * 队友领出一律 pass；本实现按真实牌型判断，把「绝不炸队友」限定在真炸弹上。
 * @param {Array} [playCards] 打算出的牌（用于识别是否用炸弹压队友）
 */
export function shouldYieldToPartnerV2(game, seat, playCards = null) {
  const partner = (seat + 2) % 4;
  if (!game.lastPlay || game.lastPlaySeat !== partner) return { pass: false };
  const partnerHand = (game.hands[partner] || []).length;
  const oppMin = oppMinCount(game, seat);

  // 对手临门（≤2 张）：必须拦，哪怕压队友
  if (oppMin <= 2) return { pass: false };

  // 真炸弹压队友 → 不让（除非能一把走完之后再说）
  const usedBomb = Array.isArray(playCards) && playCards.length >= 4
    && (playCards.info?.type ? isBombType(playCards.info.type)
      : new Set(playCards.filter((c) => !isWild(c, game.level)).map((c) => String(c.rank))).size === 1);
  if (usedBomb) return { pass: true, reason: 'v2 不炸队友' };

  // 队友快走完（≤5 张）→ 让
  if (partnerHand <= 5) return { pass: true, reason: 'v2 队友快走完' };

  // 队友手牌比对手少 → 队友领先，让它走
  if (partnerHand <= oppMin) return { pass: true, reason: 'v2 队友领先且安全' };

  return { pass: false };
}

/**
 * v2 启发式决策核心（不做搜索；MCTS 由 shared/mcts.js 承担）。
 * 与 v1 decideWithCfg 同签名，可直接作为 MCTS 的 policy 注入。
 */
export function decideWithCfg(game, seat, cfg, styleKnobs, tier = 2) {
  const level = game.level;
  const hand = game.hands[seat];
  if (!hand || hand.length === 0) return { action: 'pass' };

  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  const isLead = !prevInfo;
  const plays = enumeratePlays(hand, level, prevInfo);
  if (plays.length === 0) return { action: 'pass' };

  // ── 骨架 1：一把走完 ────────────────────────────────────────────
  const finish = plays.filter((p) => p.cards.length === hand.length);
  if (finish.length > 0) return { action: 'play', cards: finish[0].cards };

  // ── 骨架 2：队友让权（v2 自有判定，先于其它一切）────────────────
  if (!isLead && cfg.teamplay) {
    const cheapest = plays.slice().sort((a, b) => sumPower(a.cards, level) - sumPower(b.cards, level))[0];
    const y = shouldYieldToPartnerV2(game, seat, cheapest?.cards || null);
    if (y.pass) return { action: 'pass', reason: y.reason };
  }

  // ── 骨架 3：对手临门必压（能压就压，非炸弹优先）────────────────
  const oppMin = oppMinCount(game, seat);
  if (!isLead && oppMin <= (cfg.blockAt || 3)) {
    const plain = plays.filter((p) => !isBombType(p.info.type));
    const pool = plain.length ? plain : plays;
    const cheapest = pool.slice().sort((a, b) => sumPower(a.cards, level) - sumPower(b.cards, level))[0];
    if (cheapest) return { action: 'play', cards: cheapest.cards };
  }

  // ── 骨架 4：归一化评分（不含 v1 的绝对量纲）──────────────────
  const level0 = hand.length;
  // 【性能修复 2026-12-14】`before` 与候选无关（只依赖 hand/level），原先写在 map 回调内，
  // 导致每个候选都重算一次 estimateHands（内部循环 13 轮 enumeratePlays）。
  // 提到循环外后数学结果逐字节不变，只是不再重复劳动。
  // 依据：CPU 采样里 enumeratePlays 占 49.9%，其中 4601ms 来自 estimateHands@base.js。
  const before = estimateHands(hand, level);
  const scored = plays.map((p) => {
    const remain = hand.filter((c) => !p.cards.some((x) => x.id === c.id));
    // 手数增益：出这手之后还剩几手（estimateHands 是 foundation 的客观度量）
    const handsLeft = estimateHands(remain, level);
    const handsSaved = before - handsLeft;
    // 归一化到 [0,1]：最大可能收益是「从 N 手变 1 手」
    let score = before > 0 ? handsSaved / before : 0;

    // 走完的强激励（归一化，不是 v1 的 +80）
    if (handsLeft === 0) score += 1.0;
    else if (handsLeft === 1) score += 0.35;

    // 牌力消耗：按「这手用掉的 power 占手牌总 power 的比例」计价，
    // 与 v1 的绝对减项不同，量纲无关（方案 β 的关键差异）。
    const totalPow = sumPower(hand, level) || 1;
    score -= sumPower(p.cards, level) / totalPow * 0.5;

    // 张数收益（领出时鼓励多甩）：占手牌比例，同样归一化
    score += p.cards.length / level0 * (isLead ? 0.45 : 0.2);

    // 领出时偏好「难被压」的牌型（TYPE_HARDNESS 是客观属性，来自 v2 自有快照）
    if (isLead) score += (TYPE_HARDNESS[p.info.type] ?? 0) / 5 * 0.3;

    // 高牌/级牌*领出*时略微保留：用语义判定而非 >=15
    if (isLead) {
      const maxCard = p.cards.slice().sort((a, b) => power(b, level) - power(a, level))[0];
      if (maxCard && isLevelOrJoker(maxCard, level)) score -= 0.25;
      else if (maxCard && isHighCard(maxCard, level)) score -= 0.12;
    }
    return { p, score };
  });

  // ── 骨架 5：噪声（沿用 CFG.noise，档位随机性）──────────────────
  if (cfg.noise > 0) {
    for (const s of scored) s.score += (rnd() - 0.5) * 0.3 * cfg.noise;
  }

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  return { action: 'play', cards: best.p.cards };
}

/** 与 v1 同签名入口（MCTS policy.decide 用）。 */
export function decide(game, seat, tier = 2, styleKnobs) {
  return decideWithCfg(game, seat, effectiveCfg(tier, styleKnobs), styleKnobs, tier);
}


/**
 * v2 自有底座 + 共享 MCTS（路线 a 的完整形态）。
 * 用 v2 的启发式作为候选种子与 rollout 策略，注入共享搜索积木。
 * 与 v1 的 mctsDecide 调用结构一致，但策略全部来自 v2（零 v1 依赖）。
 */
export function decideWithMCTS(game, seat, cfg, tier = 4, styleKnobs) {
  const brainTier = Math.max(1, Math.min(5, Math.floor(Number(tier) || 2)));
  // 剥离 mcts 标志，避免策略种子再进搜索造成递归；沿用本档 CFG 的旋钮。
  const seedCfg = { ...(cfg || CFG[brainTier]), mcts: false, mctsWorlds: 0, mctsBudget: 0 };
  // GD_V2_WORLDS：v2 专属世界数覆盖（默认 0/未设 → 沿用 CFG 的 25，逐字节等价）。
  // 仅 v2 生效，不影响共用 CFG 的 v1。设为正数时降低采样世界数以换取确定性提速。
  const worldsOverride = Number(process.env.GD_V2_WORLDS);
  const opts = {
    worlds: Number.isFinite(worldsOverride) && worldsOverride > 0
      ? worldsOverride : (cfg?.mctsWorlds ?? 25),
    timeBudgetMs: cfg?.mctsBudget ?? 80,
    seed: (game.seed || 0) + seat * 7919,
    brainTier, seedCfg, styleKnobs,
    // 关键：注入 v2 自己的两个策略函数（策略来自 v2，零 v1 依赖）。
    // 让权规则沿用 decision_base 的 v1 口径：2026-12-14 A/B 判负后确认这是有益配合，
    // 切 shouldYieldToPartnerV2（等同 fix-yield-bomb 负向方向）已退役，默认维持原样。
    policy: { decide, decideWithCfg, shouldYield: shouldYieldToPartner },
    // 方案 A：注入 v2 自有的 MCTS 性格表（初值=历史写死值，默认逐字节等价）。
    // profile 调参底盘：经 resolveV2Profile 读 GD_MCTS_PROFILE_V2（无 env → 冻结默认同一对象）。
    profile: resolveV2Profile(),
  };
  // GD_V2_TOPK：v2 专属候选数覆盖（默认未设 → 不写该 key，走共享默认 5，逐字节等价）。
  // 仅 v2 生效，不影响共用 CFG 的 v1。设为正整数时缩小 MCTS 候选集（启发式种子 + 张数补位）。
  const topKOverride = Number(process.env.GD_V2_TOPK);
  if (Number.isInteger(topKOverride) && topKOverride > 0) opts.topK = topKOverride;
  // GD_V2_TOPK_UP：B 补缺用独立 flag 测 topK=7（GD_V2_TOPK 已被 B-2 占用，flag 全局唯一）。
  // 默认未设 → 不写该 key，走共享默认 5，逐字节等价。
  const topKUpOverride = Number(process.env.GD_V2_TOPK_UP);
  if (Number.isInteger(topKUpOverride) && topKUpOverride > 0) opts.topK = topKUpOverride;
  // GD_V2_MAXSTEPS：v2 专属 rollout 步数上限覆盖（默认未设 → 不写该 key，走共享默认 40，逐字节等价）。
  // 仅 v2 生效，不影响共用 CFG 的 v1。mctsRank 与 evalPass 共用同一 opts，故两处口径一致。
  // 注：共享默认于 2026-12-13 A 方案由 80→40；本 env 设为 80 可复现改前行为（见 v1-maxsteps-verify）。
  const stepsOverride = Number(process.env.GD_V2_MAXSTEPS);
  if (Number.isInteger(stepsOverride) && stepsOverride > 0) opts.maxSteps = stepsOverride;
  const r = decideMCTS(game, seat, opts);
  if (r) return { action: r.action, cards: r.cards, reason: `v2-MCTS(${r.source || ''})` };
  return decideWithCfg(game, seat, cfg, styleKnobs, tier);
}
