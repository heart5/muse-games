// L0 共享服务：对局回放游标（纯状态机，不认识引擎、不读写 DB）。
// 把「按动作日志重建一局」的公共状态机从两个回放工具里抽出：
//   tools/replay_analyze.mjs / tools/_ai_mistake_patterns.mjs
// 工具只保留自己的统计与输出；回放动作/阶段推进统一走本模块。
//
// 输入：createGame 产出的 game + 该局动作数组 + 牌 id 索引。
// 游标逐条 apply(action, index) 返回决策前上下文，工具据此统计。

import { createGame, play, PHASE } from './game.js';
import { isBombInfo } from './actions.js';

/** 建一局 + 牌 id 索引 */
export function createReplay({ seed, level, dealerSeat, players }) {
  const game = createGame({ seed, level, dealerSeat, players });
  const byId = new Map();
  for (const h of game.hands) for (const c of h) byId.set(c.id, c);
  return { game, byId };
}

/**
 * 回放游标。
 * apply(a, i, onBefore) → { ok, err, kind, seat, cards, p, info, prev, prevSeat,
 *                           isLead, handBefore, isBomb }
 * kind: 'play' | 'pass' | 'tribute' | 'return' | 'anti_tribute' | 'lead' | 'unknown'
 * onBefore(ctx) 在推进 game 之前调用，供调用方采集「出牌前」快照（统计/事件）
 * ——原工具里的 handLeft/oppHand 等都是出牌前值，必须保持。
 * 出错时 ok=false、err 说明原因；调用方自行计入 failed。
 */
export class ReplayCursor {
  constructor(game, byId, acts) {
    this.game = game;
    this.byId = byId;
    this.acts = acts;
  }

  apply(a, i, onBefore) {
    const g = this.game;
    const seat = a.seat;
    if (seat < 0 || seat > 3) return { ok: false, kind: 'unknown', err: 'bad seat', seat };
    let p = {};
    try { p = JSON.parse(a.payload || '{}'); } catch { /* 老日志可能无 payload */ }

    if (a.action === 'play') {
      const ids = p.cards || [];
      const cards = ids.map((id) => this.byId.get(id)).filter(Boolean);
      if (cards.length !== ids.length) return { ok: false, kind: 'play', seat, err: 'unknown card id' };
      const info = p.info || null;
      const prev = g.lastPlay ? g.lastPlay.info : null;
      const prevSeat = g.lastPlaySeat;
      const isLead = !prev || prevSeat == null || prevSeat === seat;
      const ctx = {
        ok: true, kind: 'play', seat, cards, p, info, prev, prevSeat,
        isLead, handBefore: g.hands[seat].slice(), isBomb: isBombInfo(info),
      };
      if (onBefore) onBefore(ctx);
      const r = play(g, seat, cards, 'play');
      if (!r.ok) return { ...ctx, ok: false, err: `play ${r.error}` };
      return ctx;
    }

    if (a.action === 'pass') {
      const prev = g.lastPlay ? g.lastPlay.info : null;
      const prevSeat = g.lastPlaySeat;
      const ctx = {
        ok: true, kind: 'pass', seat, p, prev, prevSeat,
        handBefore: g.hands[seat].slice(),
      };
      if (onBefore) onBefore(ctx);
      const r = play(g, seat, null, 'pass');
      if (!r.ok) return { ...ctx, ok: false, err: `pass ${r.error}` };
      return ctx;
    }

    if (a.action === 'tribute' || a.action === 'return') {
      const id = p.cards?.[0], from = p.from, to = p.to;
      if (id == null || from == null || to == null) {
        return { ok: false, kind: a.action, seat, err: 'tribute 缺字段' };
      }
      const src = g.hands[from] || [];
      const idx = src.findIndex((c) => c.id === id);
      if (idx < 0) return { ok: false, kind: a.action, seat, err: `tribute 牌不在 ${from} 手里` };
      const [moved] = src.splice(idx, 1);
      g.hands[to].push(moved);
      this.byId.set(moved.id, moved);
      const rest = this.acts.slice(i + 1);
      if (!rest.some((x) => x.action === 'tribute' || x.action === 'return')) {
        g.phase = PHASE.PLAYING;
        const firstTrib = this.acts.find((x) => x.action === 'tribute');
        if (firstTrib) {
          let tf = null;
          try { tf = JSON.parse(firstTrib.payload || '{}').from; } catch { /* ignore */ }
          if (tf != null) g.currentSeat = tf;
        }
      }
      return { ok: true, kind: a.action, seat, from, to, card: moved };
    }

    if (a.action === 'anti_tribute') {
      g.phase = PHASE.PLAYING;
      const nxt = this.acts.slice(i + 1).find((x) => x.action === 'play' || x.action === 'pass');
      g.currentSeat = nxt ? nxt.seat : seat;
      return { ok: true, kind: 'anti_tribute', seat };
    }

    if (a.action === 'lead') return { ok: true, kind: 'lead', seat };

    return { ok: true, kind: 'unknown', seat };
  }
}
