// 逐手分析器（浏览器版）：与 games/guandan/analyze_turn.js 同源契约的纯函数。
// 为浏览器直接加载，内联了必要的纯判断（identify/canBeat/isWild/isBombInfo
// 的轻量等价判断），零 import。判据保守，措辞用「疑似」，口径同
// reports/human-games-systematic-scan-1211.md。Node 端权威实现见内核模块。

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
  return !!info && (info.type === 'bomb' || info.type === 'four_kings');
}
function rk(c, level) {
  if (c.isJoker) return c.isBig ? 16 : 15;
  if (isWild(c, level)) return 14;                       // 级牌=百搭，按最大普通牌算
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
  // 炸弹必压非王炸
  const bombs = [];
  for (const arr of groups.values()) if (arr.length >= 4) bombs.push(arr);
  if (prevType === 'four_kings') return false;
  if (bombs.length && prevType !== 'four_kings') return true;
  if (prevType === 'bomb') return false;
  const need = prevType === 'pair' ? 2 : prevType === 'triple' ? 3 : 1;
  for (const arr of groups.values()) {
    if (arr.length < need) continue;
    const p = rk(arr[0], level);
    if (p > prevPower || (p === prevPower && arr.length > need)) return true;
  }
  return false;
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

  if (action === 'play' && cardCount > 0 && isBomb &&
      (prevInfo == null || (partnerSeat != null && prevSeat === partnerSeat)) &&
      cardCount < handBefore.length) {
    add('E1_EMPTY_BOMB', 'warn', '疑似空放炸弹',
      `${prevInfo == null ? '上家为空（领出即炸）' : '上家是队友（压自己人）'}，且本手后仍有牌`);
  }

  if (action === 'pass' && prevInfo && prevSeat != null && partnerSeat != null &&
      prevSeat !== partnerSeat && handBefore.length > 0 && handBefore.length <= 8 &&
      hasBeat(handBefore, level, prevInfo)) {
    add('E2_ENDGAME_NO_BLOCK', 'warn', '疑似残局不顶牌',
      `手牌仅 ${handBefore.length} 张，上家是对手且手里有能压的牌却 pass`);
  }

  if (action === 'play' && cardCount > 0) {
    const inHand = rankCounts(handBefore, level);
    const played = rankCounts(cards, level);
    let worst = null;
    for (const [rank, used] of played) {
      const remain = (inHand.get(rank) || 0) - used;
      if (remain >= 2 && (!worst || remain > worst.remain)) worst = { rank, remain };
    }
    if (worst) add('E3_SPLIT_STRUCTURE', 'info', '疑似拆结构',
      `出牌含 ${worst.rank}，同点数仍剩 ${worst.remain} 张`);
  }

  const sug = c.suggestion && typeof c.suggestion === 'object' ? c.suggestion : null;
  if (c.isHuman === true && sug) {
    const sugIds = Array.isArray(sug.cardIds) ? sug.cardIds : [];
    const sugCount = sugIds.length;
    const sugAction = sug.action ?? (sugCount ? 'play' : 'pass');
    const reasons = [];
    if (sugAction === 'play' && action === 'play' && cardCount >= sugCount + 2 && cardCount >= 3)
      reasons.push(`真人出 ${cardCount} 张，建议仅 ${sugCount} 张`);
    if (sugAction === 'play' && sugCount > 0 && action === 'pass')
      reasons.push(`真人 pass，但建议出 ${sugCount} 张非炸弹牌`);
    if (reasons.length) add('E4_WORSE_THAN_SUGGESTION', 'warn', '疑似劣于建议', reasons.join('；'));
  }

  if (isBomb && seat != null && Array.isArray(c.handsLeft) && c.handsLeft.length === 4) {
    const opp = [(seat + 1) % 4, (seat + 3) % 4].map((s) => Number(c.handsLeft[s])).filter(Number.isFinite);
    if (opp.some((n) => n <= 8))
      add('GOOD_BOMB_TIMING', 'good', '炸弹时机好', `对手出牌前仅剩 ${opp.join(' / ')} 张`);
  }

  if (action === 'play' && isLead && cardCount === 1 && handBefore.length === 1) {
    const t = info?.type;
    if (!t || t === 'single')
      add('BAD_TEMPO_ONE_CARD_LEAD', 'info', '疑似节奏问题', '只剩 1 张却用单张领出，易被下家接走');
  }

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
