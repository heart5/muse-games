// 逐手记录多维度分析：决策前上下文 → 稳定分析结构（纯函数）。
//
// 设计契约：analyzeTurn(ctx) 只吃统一的「决策前上下文」，不改 ctx、不读时钟、
// 不碰 DB / 网络 / 随机源，也绝不调用任何 AI decide / setRng（采集/分析端铁律）。
// 唯一较重的依赖是 foundation/enumeration.js 的 enumeratePlays——它是纯枚举
// （只调 identify / canBeat，无状态），用于 E2 判定「手里是否真有能压的牌」。
//
// 判据一律保守（宁可少报不误报），命中措辞用「疑似」；口径见
// reports/human-games-systematic-scan-1211.md 与 tools/v2_mistake_repro.mjs。

import { enumeratePlays } from './foundation/enumeration.js';
import { identify, canBeat } from './identify.js';
import { isBombInfo } from './actions.js';
import { isWild } from './rules.js';

/** 牌对象 → 可读牌面（王 / 花色+点数），不修改输入。 */
function cardLabel(c) {
  if (!c) return '?';
  if (c.isJoker) return c.isBig ? '大王' : '小王';
  return `${c.suit || ''}${c.rank || '?'}`;
}

/** 按自然点数计数；王与百搭（♥级牌）不计入，用于 E3 拆结构判定。 */
function naturalRankCounts(cards, level) {
  const m = new Map();
  for (const c of cards || []) {
    if (!c || c.isJoker || isWild(c, level) || c.rank == null) continue;
    m.set(c.rank, (m.get(c.rank) || 0) + 1);
  }
  return m;
}

/**
 * 纯函数逐手分析器。
 * @param {object} ctx 决策前上下文（字段见调用方契约；缺字段一律安全降级）
 * @returns {{tags: Array<{code:string,severity:string,label:string,reason:string}>,
 *            cardText:string, dims:object, summary:string}}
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
  const info = c.info ?? (cards.length ? identify(cards, level) : null) ?? null;
  const isBomb = isBombInfo(info);
  const cardCount = cards.length;

  const tags = [];
  const addTag = (code, severity, label, reason) => tags.push({ code, severity, label, reason });

  // ── E1 疑似空放炸弹 ──────────────────────────────────────────────
  // 出炸弹 + 上家为空或上家是队友，且不是靠这手炸弹把全部手牌打完走人。
  if (action === 'play' && cardCount > 0 && isBomb &&
      (prevInfo == null || (partnerSeat != null && prevSeat === partnerSeat)) &&
      cardCount < handBefore.length) {
    const why = prevInfo == null ? '上家为空（领出即炸）' : '上家是队友（压自己人）';
    addTag('E1_EMPTY_BOMB', 'warn', '疑似空放炸弹',
      `${why}，且本手后手里仍有牌（${handBefore.length - cardCount} 张）`);
  }

  // ── E2 疑似残局不顶牌 ────────────────────────────────────────────
  // pass + 出牌前手牌 ≤8 + 上家是对手 + 手里确有能压过 prevInfo 的出法。
  // 用 enumeratePlays（纯枚举）判定，避免只枚举单张/对子造成的能力面窄化。
  if (action === 'pass' && prevInfo && prevSeat != null && partnerSeat != null &&
      prevSeat !== partnerSeat && handBefore.length > 0 && handBefore.length <= 8) {
    let beat = false;
    try { beat = enumeratePlays(handBefore, level, prevInfo).length > 0; } catch { beat = false; }
    if (beat) {
      addTag('E2_ENDGAME_NO_BLOCK', 'warn', '疑似残局不顶牌',
        `手牌仅 ${handBefore.length} 张，上家（座位 ${prevSeat}）为对手且手里有能压的牌却 pass`);
    }
  }

  // ── E3 疑似拆结构 ────────────────────────────────────────────────
  // 出的牌里有某点数，且 handBefore 里同点数扣除本手用掉的之后仍剩 ≥2（拆对/拆三）。
  if (action === 'play' && cardCount > 0) {
    const inHand = naturalRankCounts(handBefore, level);
    const played = naturalRankCounts(cards, level);
    let worst = null;
    for (const [rank, used] of played) {
      const remain = (inHand.get(rank) || 0) - used;
      if (remain >= 2 && (!worst || remain > worst.remain)) worst = { rank, remain };
    }
    if (worst) {
      addTag('E3_SPLIT_STRUCTURE', 'info', '疑似拆结构',
        `出牌含 ${worst.rank}，出牌前手里同点数共 ${inHand.get(worst.rank) || 0} 张，仍剩 ${worst.remain} 张（拆对/拆三）`);
    }
  }

  // ── E4 疑似劣于建议 ──────────────────────────────────────────────
  // 仅对真人 + suggestion 存在生效；两种保守口径共用同一 code：
  //   (a) 真人出牌张数 ≥ 建议张数+2 且 ≥3（报告 E5：铺张）；
  //   (b) 真人 pass，建议出牌且建议不是炸弹（报告 E4 反向）。
  const sug = c.suggestion && typeof c.suggestion === 'object' ? c.suggestion : null;
  if (c.isHuman === true && sug) {
    const sugIds = Array.isArray(sug.cardIds) ? sug.cardIds : [];
    const sugCount = sugIds.length;
    const sugAction = sug.action ?? (sugCount ? 'play' : 'pass');
    const reasons = [];
    if (sugAction === 'play' && action === 'play' &&
        cardCount >= sugCount + 2 && cardCount >= 3) {
      reasons.push(`真人出 ${cardCount} 张，建议仅 ${sugCount} 张（多 ${cardCount - sugCount} 张）`);
    }
    if (sugAction === 'play' && sugCount > 0 && action === 'pass') {
      // 建议牌必须全在出牌前手牌里找得到才判；找不到则保守当作炸弹跳过。
      const sugCards = sugIds.map((id) => handBefore.find((x) => x && x.id === id)).filter(Boolean);
      const sugIsBomb = sugCards.length === sugCount ? isBombInfo(identify(sugCards, level)) : true;
      if (!sugIsBomb) reasons.push(`真人 pass，但建议出 ${sugCount} 张非炸弹牌`);
    }
    if (reasons.length) {
      addTag('E4_WORSE_THAN_SUGGESTION', 'warn', '疑似劣于建议', reasons.join('；'));
    }
  }

  // ── GOOD_BOMB_TIMING 炸弹时机好（info/good，非 warn）───────────────
  // 出炸弹压对手（跟牌时上家必须是对手；领出则视为压潜在对手），
  // 且对手（座位 +1 / +3）出牌前手牌 ≤8 张。
  if (isBomb && seat != null && Array.isArray(c.handsLeft) && c.handsLeft.length === 4) {
    const beatsOpp = prevInfo == null || prevSeat === null || prevSeat !== partnerSeat;
    const oppCounts = [(seat + 1) % 4, (seat + 3) % 4]
      .map((s) => Number(c.handsLeft[s]))
      .filter((n) => Number.isFinite(n));
    if (beatsOpp && oppCounts.some((n) => n <= 8)) {
      addTag('GOOD_BOMB_TIMING', 'good', '炸弹时机好',
        `出炸弹压对手，对手出牌前仅剩 ${oppCounts.join(' / ')} 张，及时逼停`);
    }
  }

  // ── PASS_LEAD 领出却 pass（规则上非法），标 info 便于复核 ──────────
  if (action === 'pass' && isLead) {
    addTag('PASS_LEAD', 'info', '领出却 pass',
      '领出位置不应出现 pass（可能日志异常或状态错位），请复核回放上下文');
  }

  // ── dims：逐手维度 ───────────────────────────────────────────────
  const beatPrev = action === 'play' && info && prevInfo ? canBeat(info, prevInfo) : null;
  const dims = {
    kind,
    action,
    isBomb,
    isLead,
    cardCount,
    wildCount: cards.filter((cd) => isWild(cd, level)).length,
    isLevel: cards.some((cd) => cd && !cd.isJoker && level != null && cd.rank === level),
    beatPrev,
    stage: c.stage ?? c.phase ?? 'unknown',
    seat,
    prevSeat,
    partnerSeat,
    infoType: info?.type ?? null,
    infoLabel: info?.label ?? null,
    handBeforeCount: handBefore.length,
  };

  // ── cardText / summary ───────────────────────────────────────────
  const cardText = cardCount ? cards.map(cardLabel).join(' ') : '过';
  const head = isLead ? '领出' : action === 'pass' ? 'pass' : prevInfo ? '跟牌' : '出牌';
  const type = info?.label ?? (cardCount ? `${cardCount}张` : '');
  const relation = action === 'pass' ? '让牌'
    : isLead ? ''
      : beatPrev === true ? '压上家' : beatPrev === false ? '未压住' : '';
  const summary = [head, type, relation, cardCount ? `${cardCount} 张` : '']
    .filter(Boolean).join('·');

  return { tags, cardText, dims, summary };
}
