// L1-4 风格校准采集器（opt-in，默认完全 no-op）
//
// 设计原则（方案 A，2026-12-06 定型）：**采集端纯记录，绝不调用任何决策函数**。
// 原因：曾尝试在线跑旋钮扫描（decideWithCfg），整局零污染验证 4/5 FAIL——
// 决策会触发共享状态/探针，无法用 RNG 游标回退撤销，污染真人局 AI 行为。
// 现在：采集只记「局面指纹 + 建议 + 真人实出」，离线用干净子进程重建跑旋钮（tools/style_scan.mjs）。
//
// 铁约束：
//   1. 默认关闭（GD_CAPTURE_STYLE!=='1'）：所有函数立即返回，零副作用、零文件写入。
//   2. 绝不碰生产 DB；只写独立 JSONL（GD_CAPTURE_FILE，默认 /tmp/style-capture.jsonl）。
//   3. 不读墙上时钟参与决策——时间戳仅作采集元数据。
//   4. 绝不 import/调用 decide / decideWithCfg / setRng / enumeratePlays 等决策函数。
//   5. 写入失败一律吞掉，绝不影响真人出牌主流程。
//
// 输出（每行一条配对样本，真人出牌时落盘）：
// { captureId, at, roomId, seat, tier, roomTier, engine, style, knobs,
//   replay:{seed,level,step,seat,hands,lastPlay,lastPlaySeat},
//   suggestedAction, suggestedCards, humanAction, humanCards, match, nCand }

import { appendFileSync } from 'node:fs';
import { resolveStyleKnobs } from '../games/guandan/capabilities.js';

const ENABLED = process.env.GD_CAPTURE_STYLE === '1';
const OUT = process.env.GD_CAPTURE_FILE || '/tmp/style-capture.jsonl';

const pending = new Map();
const key = (roomId, seat) => `${roomId}:${seat}`;
const cardId = (c) => (typeof c === 'string' ? c : c && typeof c === 'object' ? c.id : null);

/** 建议生成后调用：记录一条待对齐快照（纯数据，不决策）。 */
export function captureSuggestion({ roomId, seat, game, tier, roomTier, engine, style, suggestion }) {
  if (!ENABLED) return null;
  try {
    const id = `${roomId}:${seat}:${game?.history?.length ?? 0}:${Date.now()}`;
    const step = game?.history?.length ?? 0;
    const snap = {
      captureId: id,
      at: new Date().toISOString(),
      roomId, seat,
      tier, roomTier: roomTier ?? tier, engine, style: style ?? null,
      knobs: style ? resolveStyleKnobs(style) : {},
      step,
      // 四家手牌 + lastPlay = 完整决策局面；离线子进程据此重建
      replay: {
        seed: game?.seed ?? null,
        level: game?.level ?? null,
        step, seat,
        hands: (game?.hands || []).map((h) => (h || []).map(cardId)),
        lastPlay: game?.lastPlay
          ? { cards: (game.lastPlay.cards || []).map(cardId), info: game.lastPlay.info, seat: game.lastPlaySeat ?? null }
          : null,
        lastPlaySeat: game?.lastPlaySeat ?? null,
      },
      suggestedAction: suggestion?.action ?? null,
      suggestedCards: (suggestion?.cards ?? []).map(cardId),
      nCand: 0,   // 采集端不枚举（避免调用 ai.js）；离线端可按需算
    };
    pending.set(key(roomId, seat), snap);
    return id;
  } catch { return null; }
}

/** 真人出牌 / pass 后调用：与最近建议对齐，落盘一条样本。 */
export function captureHumanAction({ roomId, seat, action, cards, suggestion }) {
  if (!ENABLED) return;
  try {
    const k = key(roomId, seat);
    const snap = pending.get(k) || null;
    pending.delete(k);
    if (!snap) return;
    const humanCards = (cards || []).map(cardId).filter(Boolean).sort();
    const suggCards = [...(snap.suggestedCards || [])].sort();
    const match = snap.suggestedAction === action
      ? (action === 'pass' ? true
        : humanCards.length === suggCards.length && humanCards.every((c, i) => c === suggCards[i]))
      : false;
    const row = {
      ...snap,
      humanAction: action,
      humanCards,
      match,
      servedSuggestion: suggestion || null,
      humanCardsMatchedUI: suggestion
        ? JSON.stringify([...(suggestion.cards || [])].map(cardId).sort()) === JSON.stringify(humanCards)
        : null,
    };
    appendFileSync(OUT, JSON.stringify(row) + '\n', 'utf8');
  } catch { /* 采集失败绝不影响出牌 */ }
}

/** 托管落子 / 回合取消时丢弃待对齐快照。 */
export function cancelCapture(roomId, seat) {
  if (!ENABLED) return;
  pending.delete(key(roomId, seat));
}

export const CAPTURE_ENABLED = ENABLED;
export const CAPTURE_FILE = OUT;
