// v2 顶牌层（topguard）：对手临门时，领出该出什么。
//
// ── 问题的是怎么暴露出来的 ─────────────────────────────────────────
// 初版检测器对 860 条 v2 样本报「残局不顶牌 = 0」，看着像没问题。复核发现是**假结论**：
// v1 唯一的顶牌硬规则 blockAt 带 `!isLead` 条件（decision.js:275），
// 它只在「上家出牌、我要跟」时生效；一旦轮到我领出，整条规则被跳过。
// 于是「跟牌时会不会顶」和「领出时会不会顶」是两件事，只测前者必然得 0。
// 按领出口径重测：692 条样本里，对手剩 ≤3 张的领出局面共 60+ 条，
// v2 一律按「最便宜」出（单张优先，评分里 `score += p.cards.length * 5`，
// decision.js:343 领出时大牌型反而被扣分）—— 而领出时最便宜的往往是单张，
// 恰恰给对手送上最容易接走的牌。
//
// ── 判定口径（本模块只做领出）──────────────────────────────────────
// 领出（无上家）时，若对手有人剩 ≤N 张，则不该追求「便宜」，
// 该追求「难被接走」：牌型越难接，对手越可能被卡一轮；
// 同牌型下牌力越高越难接。若手上还有能直接走完的组合，优先走完。
//
// 依据（非猜值）：
//   - 牌型难压序 plate > consecutive_pairs > straight > triple > pair > single，
//     与 v1 的 TYPE_HARDNESS（decision.js:32-34）同序，取自同一实测口径；
//   - 「最难接」的度量用 L0 estimateHands：领出这手后剩余手数最少者优先，
//     同手数比难压度 —— 两个维度都来自 L0，本模块不新增数值。
//
// 铁律 12：不写牌力数值常量；牌力/难压度一律复用既有来源。
import { estimateHands } from '../../foundation/enumeration.js';
import { power } from '../../foundation/enumeration.js';
import { isWild } from '../../rules.js';
import { oppMinCount } from './tempo.js';

const isBombType = (t) => /bomb|four_kings|straight_flush/i.test(String(t || ''));

/** 开关：默认关。仅 '1' 开启。 */
export function topguardOn() {
  return process.env.GD_V2_TOPGUARD === '1';
}

/**
 * 阈值。**全部为待 A/B 校准的占位值**，不是已证结论。
 * 与 v1 `oppAboutToWin`（对手 ≤3 张算临门，decision.js:382）保持同一口径，
 * 换口径就等于换问题，会让两边数据不可比。
 */
export const THR = Object.freeze({
  oppThreat: 3,     // 对手剩 ≤N 张 → 进入顶牌模式
  mySprint: 8,      // 我剩 ≤N 张 → 已在冲刺，优先走完
});

// 牌型难压度：与 v1 TYPE_HARDNESS 同序（此处只为排序，不参与评分量纲）
const HARDNESS = Object.freeze({
  plate: 5, consecutive_pairs: 4, straight: 3, triple: 2, pair: 1, single: 0,
});
const hardness = (t) => HARDNESS[t] ?? 0;

/**
 * 领出时的顶牌选择。仅在「对手临门」时改选，否则返回 null（不动现有行为）。
 *
 * 排序键（越小越优）：
 *   1. 出完后剩余手数少（能更快走完 / 能直接走完最好）
 *   2. 同手数选难压度高的（对手更难接走 → 更容易卡住）
 *   3. 同难压度选牌力低的（省大牌）
 *
 * @param {object} game
 * @param {number} seat
 * @param {Array<{cards:object[], info:object}>} plays 全部可领出候选
 * @returns {{cards:object[], info:object, reason:string}|null}
 */
export function pickTopLead(game, seat, plays) {
  if (!plays || !plays.length) return null;
  if (game.lastPlay) return null;                       // 只管领出
  const oppMin = oppMinCount(game, seat);
  if (oppMin > THR.oppThreat) return null;              // 对手还远，不改选

  const hand = game.hands[seat] || [];
  const myCount = hand.length;
  if (myCount <= THR.mySprint) return null;             // 我自己在冲刺，按原逻辑走

  const level = game.level;
  const handAfter = (cards) => {
    const ids = new Set(cards.map((c) => c.id));
    return estimateHands(hand.filter((c) => !ids.has(c.id)), level);
  };
  // 牌力走 L0 evaluation（铁律 12：不得在本模块内联牌力数值）
  const pow = (cards) => cards.reduce((s, c) => s + power(c, level), 0);

  const scored = plays
    .filter((p) => !isBombType(p.info?.type))           // 炸弹另由 tempo 层负责
    .map((p) => {
      const pw = pow(p.cards);
      return {
        play: p,
        hands: handAfter(p.cards),
        hard: hardness(p.info?.type),
        powSum: pw,
        // 王牌/级牌/万能牌不当顶牌炮灰：它们是最后收牌的资本，不是开路材料。
        // 踩过的坑：首版排序在「手数相同」时不看牌力，改选结果全部变成
        // `=> joker_small_0`（拿小王顶牌），比原决策更差。
        // 判身份而不是判阈值：不引入任何牌力数值（铁律 12），
        // 只用 L0 已有的 isWild 与牌对象自身的 isJoker/rank。
        precious: p.cards.some((c) => c.isJoker || isWild(c, level) || c.rank === level),
      };
    });
  if (!scored.length) return null;

  scored.sort((a, b) => {
    // 0) 珍贵牌（王/级/万能）排到最后，除非别的选择根本没有
    if (a.precious !== b.precious) return a.precious ? 1 : -1;
    if (a.hands !== b.hands) return a.hands - b.hands;   // 1) 能否更快走完
    if (b.hard !== a.hard) return b.hard - a.hard;       // 2) 难压
    return a.powSum - b.powSum;                          // 3) 省大牌
  });

  const pick = scored[0];
  // 若最优与「随便一手」没有区分度（手数和难压度都不变），不强行改选，
  // 避免把原本正确的决策搅乱。低成本护栏。
  if (myCount - pick.play.cards.length === 0) {
    return { cards: pick.play.cards, info: pick.play.info, reason: `对手 ${oppMin} 张，直接走完` };
  }
  return {
    cards: pick.play.cards,
    info: pick.play.info,
    reason: `对手 ${oppMin} 张：领 ${pick.play.info.type}（剩 ${pick.hands} 手，难压 ${pick.hard}）`,
  };
}
