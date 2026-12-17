// 逐手分析器（浏览器版）：与 games/guandan/analyze_turn.js 同源契约的纯函数。
// 为浏览器直接加载，内联了必要的纯判断（identify/canBeat/isWild/isBombInfo
// 的轻量等价判断），零 import。判据保守，措辞用「疑似」，口径同
// reports/human-games-systematic-scan-1211.md。Node 端权威实现见内核模块。
// ⚠️ Phase 1 块3 定性：本文件仅供「复盘逐手分析」展示，其内联规则判断是保守近似，
// **不参与任何出牌合法性判定**。对局中的权威可出牌型由服务端 analyze 下发的 playable 提供
// （前端只读）；本副本不得被对局主流程调用，避免语义漂移影响玩家。

const RANK_ORDER = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

function cardLabel(c) {
  if (!c) return '?';
  if (c.isJoker) return c.isBig ? '大王' : '小王';
  return `${c.suit || ''}${c.rank || '?'}`;
}
function isWild(c, level) {
  return !!(c && !c.isJoker && c.suit === '♥' && String(c.rank) === String(level));
}
function isBombInfo(info) {
  if (!info) return false;
  if (info.type === 'bomb' || info.type === 'four_kings') return true;
  // 与内核/权威 repro 对齐：认同花顺等炸弹别名，避免 E1 漏报。
  return /^(straight_flush|joker_bomb|bomb5|bomb6)$/i.test(String(info.type || ''));
}
// 领出的单张是不是强牌（王 / 级牌 / 百搭）：强单张不是「送牌」，不报 E2_LEAD_WEAK。
function isStrongSingle(cards, level) {
  if (!Array.isArray(cards) || cards.length !== 1) return false;
  const c = cards[0];
  if (!c) return false;
  if (c.isJoker) return true;
  return level != null && (String(c.rank) === String(level) || isWild(c, level));
}
// 轻量牌型识别：只用于判断「建议那一手是不是炸弹」，够保守即可（识别不了返回单张）。
function identifyLite(cards, level) {
  if (!Array.isArray(cards) || !cards.length) return null;
  if (cards.length === 4 && cards.every((c) => c && !c.isJoker && c.rank === cards[0].rank))
    return { type: 'bomb', bombLevel: 3 };
  if (cards.some((c) => c && c.isJoker && c.isBig) && cards.some((c) => c && c.isJoker && !c.isBig) &&
      cards.length === 4 && cards.filter((c) => c.isJoker).length === 4)
    return { type: 'four_kings', bombLevel: 7 };
  return { type: 'single' };
}
// 与 evaluation.cardPower 同量纲（权威口径）：级牌 800 / 大王 1000 / 小王 900，
// 普通牌按 RANKS 索引+2（2→2 … A→14）。浏览器轻量判断只用大小关系，不参与计分。
function rk(c, level) {
  if (c.isJoker) return c.isBig ? 1000 : 900;
  if (isWild(c, level)) return 800;
  const i = RANK_ORDER.indexOf(String(c.rank));
  return i >= 0 ? i + 2 : 0;
}
function rankCounts(cards, level) {
  const m = new Map();
  for (const c of cards || []) {
    if (!c || c.isJoker || isWild(c, level) || c.rank == null) continue;
    m.set(c.rank, (m.get(c.rank) || 0) + 1);
  }
  return m;
}
// 轻量「手里有能压 prev 的出法」：单/对/三同 + 炸弹，足够保守判 E2。
function hasBeat(cards, level, prev) {
  if (!prev || !Array.isArray(cards)) return false;
  const groups = new Map();
  for (const c of cards) {
    if (!c || c.isJoker) continue;
    const k = isWild(c, level) ? 'W' : String(c.rank);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const prevType = prev.type || 'single';
  const prevPower = prev.power || 0;
  // 权威 E2 排除炸弹：手里只有炸弹能压时 pass 是保炸弹，不算不顶。
  if (prevType === 'four_kings') return false;
  if (prevType === 'bomb') return false;
  const need = prevType === 'pair' ? 2 : prevType === 'triple' ? 3 : 1;
  for (const arr of groups.values()) {
    if (arr.length < need) continue;
    const p = rk(arr[0], level);
    if (p > prevPower || (p === prevPower && arr.length > need)) return true;
  }
  return false;
}

// 不用炸弹也能压的替代解数量（E1 用；领出时 prevInfo=null，任何非炸弹牌都算）。
function nonBombBeat(cards, level, prev) {
  if (!Array.isArray(cards)) return 0;
  if (!prev) return cards.filter((c) => c && !c.isJoker).length;
  if (prev.type === 'bomb' || prev.type === 'four_kings') return 0;
  const groups = new Map();
  for (const c of cards) {
    if (!c || c.isJoker) continue;
    const k = isWild(c, level) ? 'W' : String(c.rank);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  const need = prev.type === 'pair' ? 2 : prev.type === 'triple' ? 3 : 1;
  let n = 0;
  for (const arr of groups.values()) {
    if (arr.length < need || arr.length >= 4) continue; // 4 张按炸弹算，不算替代
    const p = rk(arr[0], level);
    if (p > (prev.power || 0)) n++;
  }
  return n;
}

// 手上有没有非单张、非炸弹的牌型（E2a 领出送单张用）。
function hasHarder(cards, level) {
  if (!Array.isArray(cards)) return 0;
  const groups = new Map();
  for (const c of cards) {
    if (!c || c.isJoker) continue;
    const k = isWild(c, level) ? 'W' : String(c.rank);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  let n = 0;
  for (const arr of groups.values()) {
    if (arr.length === 2 || arr.length === 3) n++;    // 对子/三同
    else if (arr.length >= 5) n++;                    // 长牌型（含顺子近似）
  }
  return n;
}

/**
 * 纯函数逐手分析器（浏览器版）。
 * @param {object} ctx 统一决策前上下文（见 games/guandan/decision_context.js）
 * @returns {{tags:Array, notes:string[], dims:object, cardText:string, summary:string}}
 */
export function analyzeTurn(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const cards = Array.isArray(c.cards) ? c.cards : [];
  const handBefore = Array.isArray(c.handBefore) ? c.handBefore : [];
  const level = c.level ?? null;
  const seat = Number.isInteger(c.seat) ? c.seat : null;
  const partnerSeat = seat == null ? null : (seat + 2) % 4;
  const prevSeat = Number.isInteger(c.prevSeat) ? c.prevSeat : null;
  const action = c.action ?? c.kind ?? (cards.length ? 'play' : 'pass');
  const kind = c.kind ?? action;
  const isLead = c.isLead === true;
  const prevInfo = c.prev ?? c.prevInfo ?? null;
  const info = c.info ?? null;
  const isBomb = isBombInfo(info);
  const cardCount = cards.length;
  const tags = [];
  const notes = [];
  const add = (code, severity, label, reason) => tags.push({ code, severity, label, reason });

  // E1 空放炸弹：与内核同口径——上家非炸弹 + 有不用炸弹也能压的替代解。
  const prevIsBomb = !!(prevInfo && /bomb/i.test(prevInfo.type || ''));
  if (action === 'play' && cardCount > 0 && isBomb && !prevIsBomb) {
    const alts = nonBombBeat(handBefore, level, prevInfo);
    if (alts > 0 && cardCount < handBefore.length)
      add('E1_EMPTY_BOMB', 'warn', '疑似空放炸弹',
        `有 ${alts} 种不用炸弹也能压的出法，仍出炸弹且手里还剩牌`);
  }

  // E2 残局不顶牌：核心是对手临门（handsLeft 对手 ≤3），不是自己牌少。
  const handsLeft = Array.isArray(c.handsLeft) ? c.handsLeft : [99, 99, 99, 99];
  const opp = seat == null ? [] : [(seat + 1) % 4, (seat + 3) % 4];
  const oppRemain = opp.length ? Math.min(...opp.map((s) => Number(handsLeft[s]) || 99)) : 99;
  if (oppRemain <= 3 && prevSeat != null && partnerSeat != null && prevSeat !== partnerSeat) {
    const beat = hasBeat(handBefore, level, prevInfo);
    if (action === 'pass' && beat)
      add('E2_ENDGAME_NO_BLOCK', 'warn', '疑似残局不顶牌',
        `对手仅剩 ${oppRemain} 张，上家是对手且手里有能压的牌却 pass`);
    else if (action === 'play' && prevInfo && !isBomb && info && info.type !== prevInfo.type && beat)
      add('E2_ENDGAME_NO_BLOCK', 'warn', '疑似残局不顶牌',
        `对手仅剩 ${oppRemain} 张，跟牌出更小且有能压的牌`);
  }
  // E2a 残局送单张：对手临门 + 领出单张且手里另有更难接的牌型（走人除外）。
  if (oppRemain <= 3 && action === 'play' && isLead && info && info.type === 'single' &&
      !isStrongSingle(cards, level) && handBefore.length > 1) {
    const harder = hasHarder(handBefore, level);
    if (harder > 0) add('E2_LEAD_WEAK', 'warn', '疑似残局送单张',
      `对手仅剩 ${oppRemain} 张却领出单张，手里另有 ${harder} 种更难被接的牌型`);
  }

  // E3 拆结构：仅单张（报告口径），同点数仍剩 ≥2。
  if (action === 'play' && cardCount === 1 && info && info.type === 'single') {
    const inHand = rankCounts(handBefore, level);
    const played = rankCounts(cards, level);
    for (const [rank, used] of played) {
      const remain = (inHand.get(rank) || 0) - used;
      if (remain >= 2) {
        add('E3_SPLIT_STRUCTURE', 'info', '疑似拆结构',
          `出单张 ${rank}，同点数仍剩 ${remain} 张`);
        break;
      }
    }
  }

  const sug = c.suggestion && typeof c.suggestion === 'object' ? c.suggestion : null;
  if (c.isHuman === true && sug) {
    const sugIds = Array.isArray(sug.cardIds) ? sug.cardIds : [];
    const sugCount = sugIds.length;
    const sugAction = sug.action ?? (sugCount ? 'play' : 'pass');
    if (sugAction === 'play' && action === 'play' && cardCount >= sugCount + 2 && cardCount >= 3)
      add('E5_OVERPLAY', 'warn', '疑似铺张', `真人出 ${cardCount} 张，建议仅 ${sugCount} 张`);
    if (sugAction === 'play' && sugCount > 0 && action === 'pass' &&
        !(prevSeat != null && partnerSeat != null && prevSeat === partnerSeat)) {
      // 排除「上家是队友」：不压队友是正确的配合，不是「劣于建议」（与 E2 同口径）。
      const sugCards = sugIds.map((id) => handBefore.find((x) => x && x.id === id)).filter(Boolean);
      const sugIsBomb = sugCards.length === sugCount ? isBombInfo(identifyLite(sugCards, level)) : true;
      if (!sugIsBomb) {
        const sev = oppRemain <= 3 ? 'warn' : 'info';
        add('E4_WORSE_THAN_SUGGESTION', sev, '疑似劣于建议',
          `真人 pass，但建议出 ${sugCount} 张非炸弹牌${sev === 'warn' ? '（对手临门）' : ''}`);
      }
    }
  }

  const hasE1 = tags.some((t) => t.code === 'E1_EMPTY_BOMB');
  if (isBomb && !hasE1 && seat != null && oppRemain <= 3 &&
      (prevInfo == null || prevSeat === null || prevSeat !== partnerSeat))
    add('GOOD_BOMB_TIMING', 'good', '炸弹时机好', `出炸弹压对手，对手出牌前仅剩 ${oppRemain} 张`);

  const seen = new Set();
  for (const cd of cards) {
    if (!cd) continue;
    let text = null;
    if (cd.isJoker) text = `关键牌：${cd.isBig ? '大王' : '小王'}`;
    else if (level != null && String(cd.rank) === String(level))
      text = `关键牌：${cardLabel(cd)}${isWild(cd, level) ? '（百搭）' : '（级牌）'}`;
    if (text && !seen.has(text)) { seen.add(text); notes.push(text); }
  }

  const dims = {
    kind, action, isBomb, isLead, cardCount,
    wildCount: cards.filter((cd) => isWild(cd, level)).length,
    isLevel: cards.some((cd) => cd && !cd.isJoker && level != null && String(cd.rank) === String(level)),
    beatPrev: null,
    stage: c.stage ?? c.phase ?? 'unknown',
    seat, prevSeat, partnerSeat,
    infoType: info?.type ?? null,
    infoLabel: info?.label ?? null,
    handBeforeCount: handBefore.length,
  };
  const cardText = cardCount ? cards.map(cardLabel).join(' ') : '过';
  const head = isLead ? '领出' : action === 'pass' ? 'pass' : prevInfo ? '跟牌' : '出牌';
  const type = info?.label ?? (cardCount ? `${cardCount}张` : '');
  const summary = [head, type, cardCount ? `${cardCount} 张` : ''].filter(Boolean).join('·');
  return { tags, notes, dims, cardText, summary };
}
