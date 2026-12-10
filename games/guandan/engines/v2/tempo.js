// v2 节奏层（tempo）：领出时的炸弹时机判断。
//
// ── 为什么这个模块存在 ─────────────────────────────────────────────
// 真实牌局复现（data/style-capture-prod-1210.jsonl，692 条可重建样本）：
//   炸弹出牌 108 次，其中 23 次**存在「不用炸弹也能压/能领」的替代**（21%）。
//   这 23 次的 100% 都发生在**领出**（lastPlay 为空）时，跟牌时一次都没有。
//   其中对手剩 2-3 张的 4 次、剩≤1 张的 2 次 —— 即「对手快走完时，
//   我领出一枚 4 张炸弹，而手上明明有单张可走」。
//
// 这不是参数没调好，是两个既有缺陷在同一决策点叠加：
//   (a) v1 决策层唯一的「顶牌」硬规则 blockAt（engines/v1/decision.js:275）
//       带 `!isLead` 条件 —— **领出时完全不生效**；
//   (b) 炸弹评分（decision.js:378-390）只看自己手数和对手剩牌，
//       从不问「这枚炸弹花掉之后，我的剩余手数是不是反而变多」。
//
// ── 为什么不在 v1 改 ───────────────────────────────────────────────
// v1 磐石是生产默认引擎且 frozen:true，动它的决策路径等于改所有 v1 对局。
// 本模块只在 v2 决策链里、在 fallbackDecide **之前**介入，
// 且开关默认关闭（GD_V2_TEMPO 未设/'0' ⇒ 恒等映射，零行为变化）。
//
// ── 与已退役 GD_BOMB_TIMING 的关系 ─────────────────────────────────
// 历史 bomb-timing（ai_mcts.js 篩「坏时机」）实测负收益 45.4%/240 局，已退役，
// **不得复活**。本模块是不同的机制：不筛 MCTS 候选，而是用 L0 的 estimateHands
// 比较「炸弹出手后剩余手数」与「普通牌出手后剩余手数」——只问一个可验证的问题：
// 这枚炸弹有没有把我的手数缩短？没有，就是空放。
//
// 铁律 12：本模块不写任何牌力数值常量，牌力一律经 L0 evaluation（此处只用
// estimateHands 的比较，不引入量纲）。
import { estimateHands, power } from '../../foundation/enumeration.js';

const isBombType = (t) => /bomb|four_kings|straight_flush/i.test(String(t || ''));

/** 开关：默认关。仅 '1' 开启（与 v2 其它层同语义）。 */
export function tempoOn() {
  return process.env.GD_V2_TEMPO === '1';
}

/** 阈值（A/B 校准前一律用保守默认；禁止猜值写死为新结论）。 */
export const THR = Object.freeze({
  // 对手剩牌 ≤ 此数才算「威胁期」。取 3：与 v1 `oppAboutToWin`（decision.js:382）同口径。
  oppThreat: 3,
});

/** 该座位对手两人（对门队伍之外的两位）。 */
export function oppSeatsOf(seat) {
  return [(seat + 1) % 4, (seat + 3) % 4];
}

/** 对手最少剩牌；已走完（finishRank 有值）的对手不计。 */
export function oppMinCount(game, seat) {
  const fr = game.finishRank || {};
  const live = oppSeatsOf(seat).filter((s) => !fr[s]);
  if (!live.length) return 0;
  return Math.min(...live.map((s) => (game.hands[s] || []).length));
}

/** 出掉这些牌之后，手上还要几手走完（L0 estimateHands，客观口径）。 */
function handsAfter(hand, cards, level) {
  const ids = new Set((cards || []).map((c) => c.id));
  return estimateHands(hand.filter((c) => !ids.has(c.id)), level);
}

/**
 * 领出时判定：这枚炸弹是不是「空放」。
 *
 * 空放 = 同时满足：
 *   1. 当前是领出（无上家要压）；
 *   2. 候选是炸弹，且手上存在非炸替代；
 *   3. **炸弹不比最好的非炸替代更省手数**（即：炸出去之后剩余手数
 *      没有严格减少 —— 那么这枚炸弹本就是多余的）。
 *   4. 未处于「对手快走完」的刚需期（那时炸弹该炸，不判空放）。
 *
 * @returns {{waste:boolean, best?:object, bombHands?:number, altHands?:number, reason?:string}}
 */
export function judgeBombWaste(game, seat, bombPlay, altPlays) {
  const hand = game.hands[seat] || [];
  const level = game.level;
  const out = { waste: false };

  if (!bombPlay || !bombPlay.cards?.length) return out;
  if (!isBombType(bombPlay.info?.type)) return out;
  if (game.lastPlay) return out;                       // 只在领出时判
  const oppMin = oppMinCount(game, seat);
  if (oppMin <= THR.oppThreat) return out;             // 对手临门，炸弹该炸

  const alts = (altPlays || []).filter((p) => !isBombType(p.info?.type));
  if (!alts.length) return out;                        // 只有炸弹能出，合法

  const bombHands = handsAfter(hand, bombPlay.cards, level);
  // 最好的非炸替代：**先比剩余手数，再比牌力便宜**。
  //
  // 踩过的坑（真实复现抓到的）：只按「剩余手数最少」选，同手数取到第一个候选，
  // 结果 5 条改选全部变成「拿大小王去顶牌」——
  //   play:♠7♣7♦7♦7  =>  play:joker_small_0
  // 这等于把最珍贵的牌当炮灰，比空放炸弹更糟。炸弹至少能收牌权，王牌单张只能送。
  // 正解：同手数时取牌力最低的那手（power 走 L0 evaluation，不在此内联数值）。
  let best = null, altHands = Infinity, bestPow = Infinity;
  for (const p of alts) {
    const h = handsAfter(hand, p.cards, level);
    const pw = p.cards.reduce((s, c) => s + power(c, level), 0);
    if (h < altHands || (h === altHands && pw < bestPow)) {
      altHands = h; bestPow = pw; best = p;
    }
  }
  out.bombHands = bombHands;
  out.altHands = altHands;
  out.best = best;
  // 炸弹必须**严格**更省手数才值得；持平或更差即为空放
  out.waste = bombHands >= altHands;
  if (out.waste) {
    out.reason = `炸弹后剩 ${bombHands} 手，${best.info.type} 后剩 ${altHands} 手（对手 ${oppMin} 张）`;
  }
  return out;
}
