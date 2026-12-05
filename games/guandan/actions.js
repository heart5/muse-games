// L0 共享服务：动作语义（纯函数，无状态，不认识引擎）。
// 回放/错牌/评测工具统一从这里取「一手牌是什么」，不再各自内联判断。
// 数值口径全部来自 evaluation.js（铁律 12）。

import { cardValue, LEVEL_CARD_VALUE } from './evaluation.js';

export { cardValue, LEVEL_CARD_VALUE };

export const RANK_SET = new Set(['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A']);
const LV = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };

/** 级牌值 → rank 字符串（旧库 level_start 的 11..14 编码） */
export function levelRank(value) {
  return LV[Number(value)] || String(value);
}

/** 从牌 id（如 ♥K_1 / joker_big_0）提取 rank */
export function rankFromCardId(id) {
  return String(id).replace(/^[♠♥♣♦]/, '').replace(/_\d+$/, '');
}

/**
 * 从回放动作日志反推级牌：
 * info.power === LEVEL_CARD_VALUE 的普通牌型，其首张 rank 即级牌。
 * 只有唯一候选才返回，否则 null。两个回放工具原本各写一份，现统一于此。
 */
export function inferLevel(acts) {
  const votes = new Map();
  for (const a of acts) {
    let p;
    try { p = JSON.parse(a.payload || '{}'); } catch { continue; }
    if (!p.info || p.info.power !== LEVEL_CARD_VALUE || !p.cards?.length) continue;
    const rank = rankFromCardId(p.cards[0]);
    if (RANK_SET.has(rank)) votes.set(rank, (votes.get(rank) || 0) + 1);
  }
  return votes.size === 1 ? [...votes.keys()][0] : null;
}

/** 从动作日志推断先出座位：有进贡→进贡方；否则第一条 play 的座位。 */
export function inferDealer(acts) {
  const firstPlay = acts.find((a) => a.action === 'play');
  const trib = acts.find((a) => a.action === 'tribute');
  if (trib) {
    let pl = {};
    try { pl = JSON.parse(trib.payload || '{}'); } catch { /* ignore */ }
    if (pl.from != null) return pl.from;
  }
  return firstPlay ? firstPlay.seat : 0;
}

/** 一手牌信息是不是炸弹 / 四大天王 */
export function isBombInfo(info) {
  return !!info && (info.type === 'bomb' || info.type === 'four_kings');
}

/** 是否压队友的牌 */
export function isPartnerSteal(seat, prevSeat) {
  return prevSeat != null && (seat + 2) % 4 === prevSeat;
}

/** 是否下家顺过上家领牌 */
export function isNextSeat(seat, prevSeat) {
  return prevSeat != null && (seat + 1) % 4 === prevSeat;
}
