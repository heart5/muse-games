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
import { isBombInfo as isBombInfoBase } from './actions.js';
import { isWild } from './rules.js';

/**
 * 炸弹判据（与 tools/v2_mistake_repro.mjs 的权威正则同口径）：
 * 内核 actions.isBombInfo 只认 bomb / four_kings；权威脚本还认同花顺等别名
 * （straight_flush / joker_bomb / bomb5 / bomb6）。这里补齐别名，避免 E1 漏报。
 */
function isBombInfo(info) {
  if (!info) return false;
  if (isBombInfoBase(info)) return true;
  return /^(straight_flush|joker_bomb|bomb5|bomb6)$/i.test(String(info.type || ''));
}

/** 领出的单张是不是强牌（王 / 级牌 / 百搭）：强单张不是「送牌」，不报 E2_LEAD_WEAK。 */
function isStrongSingle(cards, level) {
  if (!Array.isArray(cards) || cards.length !== 1) return false;
  const c = cards[0];
  if (!c) return false;
  if (c.isJoker) return true;
  return level != null && (String(c.rank) === String(level) || isWild(c, level));
}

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

  // ── E1 疑似空放炸弹（与 tools/v2_mistake_repro.mjs:87 同口径）───
  // 权威口径：出炸弹 + 上家不是炸弹（对轰必须跟）+ 手里存在「不用炸弹也能压」的替代出法。
  // 只有炸弹能压、或靠这手炸弹走人，都是合法，不报。
  const prevIsBomb = !!(prevInfo && /bomb/i.test(prevInfo.type || ''));
  if (action === 'play' && cardCount > 0 && isBomb && !prevIsBomb) {
    let alts = [];
    try {
      alts = enumeratePlays(handBefore, level, prevInfo)
        .filter((p) => !isBombInfo(p.info))
        .filter((p) => canBeat(p.info, prevInfo));
    } catch { alts = []; }
    if (alts.length > 0 && cardCount < handBefore.length) {
      addTag('E1_EMPTY_BOMB', 'warn', '疑似空放炸弹',
        `有 ${alts.length} 种不用炸弹也能压的出法，仍出炸弹且手里还剩牌`);
    }
  }

  // ── E2 疑似残局不顶牌（与 tools/v2_mistake_repro.mjs:115 同口径）──
  // 核心是「对手临门」（handsLeft 里对手 ≤3），不是自己牌少：
  //   E2b 跟牌放过/出更小：对手临门 + 上家非队友 + 能压却 pass/出更小；
  //   E2a 领出单张送牌：对手临门 + 领出单张且手里另有更难接的牌型（走人那张除外）。
  const handsLeft = Array.isArray(c.handsLeft) ? c.handsLeft : [99, 99, 99, 99];
  const oppSeats = seat == null ? [] : [(seat + 1) % 4, (seat + 3) % 4];
  const oppRemain = oppSeats.length ? Math.min(...oppSeats.map((s) => Number(handsLeft[s]) || 99)) : 99;
  const TOPTHREAT = 3;
  let beat = [];
  if (oppRemain <= TOPTHREAT && prevSeat != null && partnerSeat != null && prevSeat !== partnerSeat) {
    // 权威口径排除炸弹：手里只有炸弹能压时 pass 是保炸弹，不算不顶。
    try {
      beat = enumeratePlays(handBefore, level, prevInfo)
        .filter((p) => !isBombInfo(p.info))
        .filter((p) => canBeat(p.info, prevInfo));
    } catch { beat = []; }
    if (action === 'pass' && beat.length > 0) {
      addTag('E2_ENDGAME_NO_BLOCK', 'warn', '疑似残局不顶牌',
        `对手仅剩 ${oppRemain} 张，上家是对手且手里有能压的牌却 pass`);
    } else if (action === 'play' && prevInfo && !isBomb && info && !canBeat(info, prevInfo) && beat.length > 0) {
      addTag('E2_ENDGAME_NO_BLOCK', 'warn', '疑似残局不顶牌',
        `对手仅剩 ${oppRemain} 张，跟牌出更小且有能压的牌`);
    }
  }
  if (oppRemain <= TOPTHREAT && action === 'play' && isLead && info && info.type === 'single' &&
      !isStrongSingle(cards, level) && handBefore.length > 1) {
    let harder = [];
    try {
      harder = enumeratePlays(handBefore, level, null)
        .filter((p) => p.info.type !== 'single' && !isBombInfo(p.info));
    } catch { harder = []; }
    if (harder.length > 0) {
      addTag('E2_LEAD_WEAK', 'warn', '疑似残局送单张',
        `对手仅剩 ${oppRemain} 张却领出单张，手里另有 ${harder.length} 种更难被接的牌型`);
    }
  }

  // ── E3 疑似拆结构（报告口径：出单张但同点数仍剩 ≥2，排除百搭）──
  if (action === 'play' && cardCount === 1 && info && info.type === 'single') {
    const inHand = naturalRankCounts(handBefore, level);
    const played = naturalRankCounts(cards, level);
    for (const [rank, used] of played) {
      const remain = (inHand.get(rank) || 0) - used;
      if (remain >= 2) {
        addTag('E3_SPLIT_STRUCTURE', 'info', '疑似拆结构',
          `出单张 ${rank}，同点数仍剩 ${remain} 张（拆对/拆三）`);
        break;
      }
    }
  }

  // ── E4 / E5 与建议对照（报告分两类，不合并，便于分别计数）────────
  // E5 铺张：真人出牌张数 ≥ 建议+2 且 ≥3（报告 E5 ≈2.2%）。
  // E4 反向：真人 pass 但建议出非炸弹牌；刻意保守——pass 可能是正确保牌，
  //   仅在「对手临门」时才升为 warn，否则只标 info 待复核。
  const sug = c.suggestion && typeof c.suggestion === 'object' ? c.suggestion : null;
  if (c.isHuman === true && sug) {
    const sugIds = Array.isArray(sug.cardIds) ? sug.cardIds : [];
    const sugCount = sugIds.length;
    const sugAction = sug.action ?? (sugCount ? 'play' : 'pass');
    if (sugAction === 'play' && action === 'play' &&
        cardCount >= sugCount + 2 && cardCount >= 3) {
      addTag('E5_OVERPLAY', 'warn', '疑似铺张',
        `真人出 ${cardCount} 张，建议仅 ${sugCount} 张（多 ${cardCount - sugCount} 张）`);
    }
    if (sugAction === 'play' && sugCount > 0 && action === 'pass' &&
        !(prevSeat != null && partnerSeat != null && prevSeat === partnerSeat)) {
      // 排除「上家是队友」：不压队友是正确的配合，不是「劣于建议」（与 E2 同口径）。
      // 建议牌必须全在出牌前手牌里找得到才判；找不到则保守当作炸弹跳过。
      const sugCards = sugIds.map((id) => handBefore.find((x) => x && x.id === id)).filter(Boolean);
      const sugIsBomb = sugCards.length === sugCount ? isBombInfo(identify(sugCards, level)) : true;
      if (!sugIsBomb) {
        const oppSeats2 = seat == null ? [] : [(seat + 1) % 4, (seat + 3) % 4];
        const oppRemain2 = oppSeats2.length
          ? Math.min(...oppSeats2.map((s) => Number(handsLeft[s]) || 99)) : 99;
        const sev = oppRemain2 <= 3 ? 'warn' : 'info';
        addTag('E4_WORSE_THAN_SUGGESTION', sev, '疑似劣于建议',
          `真人 pass，但建议出 ${sugCount} 张非炸弹牌${sev === 'warn' ? '（对手临门）' : ''}`);
      }
    }
  }

  // ── GOOD_BOMB_TIMING 炸弹时机好（good，与 E1 互斥避免自相矛盾）────
  // 仅当「不是空放炸弹」且对手临门（≤3，与 E2 顶牌阈值一致）时标正面。
  const hasE1 = tags.some((t) => t.code === 'E1_EMPTY_BOMB');
  if (isBomb && !hasE1 && seat != null && oppRemain <= 3 &&
      (prevInfo == null || prevSeat === null || prevSeat !== partnerSeat)) {
    addTag('GOOD_BOMB_TIMING', 'good', '炸弹时机好',
      `出炸弹压对手，对手出牌前仅剩 ${oppRemain} 张，及时逼停`);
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
