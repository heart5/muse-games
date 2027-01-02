// 逐手决策前上下文采集（纯函数，绝不调用任何决策函数）。
//
// 设计要点（与 platform/style_capture.js 同一铁律）：
//   1. 采集端只记事实：调用方在 play() 之前调用 snapshotDecisionContext()，
//      把「出牌前局面 + 当时给真人的建议」冻结成普通对象；不跑 AI、不读时钟参与决策。
//   2. 不修改传入的 game / room 对象：只读取并产出新对象。
//   3. 手牌不整副落库：seed + 动作序列可精确重建；这里只记「剩余张数」等分析必需的轻量事实。
//   4. 兼容老库：老对局没有这些字段，回放端走 seed 重建路径，分析器按缺省值处理。
//
// 输出结构与 tools/analyze_turn.mjs 的 analyzeTurn(ctx) 契约一致，前端/后端共用。

const cardId = (c) => (typeof c === 'string' ? c : c && typeof c === 'object' ? c.id : null);

/**
 * 取某座位的一手牌在「决策前」的完整上下文。
 * @param {object} g game 对象（出牌前状态）
 * @param {number} seat 出牌座位
 * @param {object} opts
 * @param {number} opts.step 当前 history.length（即本手 seq）
 * @param {string} opts.action 'play' | 'pass'
 * @param {Array} opts.cards 本手牌（牌对象或 id）
 * @param {object} opts.info identify 结果（pass 为 null）
 * @param {object|null} opts.suggestion 服务端当时给真人的建议 {seat, action, cards:[id]}
 * @param {boolean} opts.isHuman 是否真人（托管/AI 为 false）
 * @param {object} opts.meta 房间元数据 {roomId, engine, aiTier, isAI, userId, ...}
 * @param {object|null} opts.v3Fallback v3 引擎观测标记 {kind, opens?, decideMs?, sanitizeReject?}，仅回退时传入；正常决策为 null
 * @param {string|null} opts.v3L0Post v3 L0 后处理标签（P0~P3），仅发生改判时传入；否则 null
 * @param {string|null} opts.tributeSource 贡还选牌来源（共享策略 / 内置兜底），仅 AI 贡还代选时传入；否则 null
 */
export function snapshotDecisionContext(g, seat, { step, action, cards = [], info = null, suggestion = null, isHuman = false, meta = {}, v3Fallback = null, v3L0Post = null, tributeSource = null } = {}) {
  const partnerSeat = (seat + 2) % 4;
  const prev = g.lastPlay || null;
  return {
    seq: step,
    seat,
    action,
    cardIds: (cards || []).map(cardId).filter(Boolean),
    info: info || null,
    prevInfo: prev ? prev.info || null : null,
    prevSeat: prev ? (g.lastPlaySeat ?? null) : null,
    isLead: !prev || g.lastPlaySeat === seat,
    handBefore: (g.hands?.[seat] || []).map((c) => ({ ...c })),
    handsLeft: [0, 1, 2, 3].map((s) => g.hands?.[s]?.length || 0),
    level: g.level ?? '2',
    partnerSeat,
    isHuman: !!isHuman,
    suggestion: suggestion ? {
      action: suggestion.action ?? null,
      cardIds: (suggestion.cards || []).map(cardId).filter(Boolean),
      source: suggestion.source || 'turnSuggestion',
    } : null,
    phase: g.phase ?? 'playing',
    meta: {
      roomId: meta.roomId ?? null,
      engine: meta.engine ?? null,
      aiTier: meta.aiTier ?? null,
      isAI: !!meta.isAI,
      userId: meta.userId ?? null,
      // v3 引擎可观测性（2026-12-18 / 2026-12-25）：仅回退时落标记，正常决策省略该键（零行为变化）。
      ...(v3Fallback ? {
        v3Fallback: v3Fallback.kind ?? null,
        ...(v3Fallback.opens != null ? { v3FuseOpens: v3Fallback.opens } : {}),
        ...(v3Fallback.decideMs != null ? { decideMs: v3Fallback.decideMs } : {}),
        ...(v3Fallback.sanitizeReject != null ? { v3SanitizeReject: v3Fallback.sanitizeReject } : {}),
      } : {}),
      // P3 生产可观测性：L0 后处理标签与 C4 贡还决策来源，仅非 null 时落键（零行为变化）。
      ...(v3L0Post != null ? { v3L0Post } : {}),
      ...(tributeSource != null ? { tributeSource } : {}),
    },
    at: new Date().toISOString(),
  };
}

/** 序列化为可落库的轻量对象（去掉整副手牌对象，只留 id + 张数）。 */
export function packDecisionContext(ctx) {
  if (!ctx) return null;
  return {
    seq: ctx.seq,
    seat: ctx.seat,
    action: ctx.action,
    cardIds: ctx.cardIds,
    info: ctx.info,
    prevInfo: ctx.prevInfo,
    prevSeat: ctx.prevSeat,
    isLead: ctx.isLead,
    handIds: ctx.handBefore.map(cardId).filter(Boolean),
    handsLeft: ctx.handsLeft,
    level: ctx.level,
    partnerSeat: ctx.partnerSeat,
    isHuman: ctx.isHuman,
    suggestion: ctx.suggestion,
    phase: ctx.phase,
    meta: ctx.meta,
    at: ctx.at,
  };
}

/** 从落库的轻量对象还原为 analyzeTurn(ctx) 可用的结构。 */
export function unpackDecisionContext(packed, byId) {
  if (!packed) return null;
  const get = (id) => (byId && byId.get ? byId.get(id) : null) || { id };
  return {
    seq: packed.seq,
    seat: packed.seat,
    action: packed.action,
    cardIds: packed.cardIds || [],
    cards: (packed.cardIds || []).map(get),
    info: packed.info || null,
    prevInfo: packed.prevInfo || null,
    prevSeat: packed.prevSeat ?? null,
    isLead: !!packed.isLead,
    handBefore: (packed.handIds || []).map(get),
    handsLeft: packed.handsLeft || [0, 0, 0, 0],
    level: packed.level ?? '2',
    partnerSeat: packed.partnerSeat ?? ((packed.seat ?? 0) + 2) % 4,
    isHuman: !!packed.isHuman,
    suggestion: packed.suggestion || null,
    phase: packed.phase || 'playing',
    meta: packed.meta || {},
    at: packed.at || null,
  };
}
