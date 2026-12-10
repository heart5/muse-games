#!/usr/bin/env node
// AI 失误模式分析（只读回放）：不顶牌（领出最小被下家顺）/ 队友抢牌权
// 用法: node tools/_ai_mistake_patterns.mjs <dbPath> <outJson>
import { DatabaseSync } from 'node:sqlite';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { inferLevel, inferDealer, levelRank, isPartnerSteal, isNextSeat } from '../games/guandan/actions.js';
import { createReplay, ReplayCursor } from '../games/guandan/replay.js';

const dbPath = process.argv[2] || '/home/baiyefeng/Codebase/muse-games/data/muse.db';
const outPath = process.argv[3] || '/tmp/ai-patterns.json';
const db = new DatabaseSync(dbPath, { readOnly: true });
const all = (s, ...p) => db.prepare(s).all(...p);

const matches = all('SELECT id, seed, level_start FROM matches ORDER BY id');
const humanSeats = new Map();
for (const r of all('SELECT match_id, seat, user_id FROM match_players WHERE user_id IS NOT NULL')) {
  if (!humanSeats.has(r.match_id)) humanSeats.set(r.match_id, new Set());
  humanSeats.get(r.match_id).add(r.seat);
}
const noTop = [];        // 领出最小牌，被下家（对手）顺过
const partnerSteal = [];  // 队友互抢牌权（压队友的牌）
let replayed = 0, failed = 0;

for (const m of matches) {
  const acts = all('SELECT seq,seat,action,payload FROM match_actions WHERE match_id=? ORDER BY seq', m.id);
  if (!acts.length) continue;
  const dealer = inferDealer(acts);
  const level = inferLevel(acts) || levelRank(m.level_start);
  let g, byId, cursor;
  try {
    ({ game: g, byId } = createReplay({ seed: m.seed, level, dealerSeat: dealer,
      players: [0,1,2,3].map(s => ({ seat: s, name: 'S'+s, isAI: true })) }));
    cursor = new ReplayCursor(g, byId, acts);
  } catch { failed++; continue; }
  const humans = humanSeats.get(m.id) || new Set();
  let ok = true, leadCtx = null;

  for (let i = 0; i < acts.length; i++) {
    const a = acts[i];
    const seat = a.seat;
    const onBefore = (ctx) => {
      if (ctx.kind === 'play') {
        const p = ctx.p;
        const pw = p.info ? (p.info.power || 0) : 0;
        const tp = p.info ? p.info.type : null;
        const handBefore = ctx.handBefore;
        if (ctx.isLead) {
          let isMin = false, hasBigger = false;
          try {
            const ps = enumeratePlays(handBefore, level, null).filter(x => x.info.type === tp);
            if (ps.length) {
              const mp = Math.min(...ps.map(x => x.info.power));
              isMin = pw <= mp;
              hasBigger = ps.some(x => x.info.power > pw);
            }
          } catch {}
          leadCtx = { seat, pw, tp, isMin, hasBigger, handLen: handBefore.length, human: humans.has(seat), seq: a.seq, level };
        } else {
          // 队友抢牌权 / 不顶牌（L0 共享语义判据）
          if (isPartnerSteal(seat, ctx.prevSeat)) {
            partnerSteal.push({ m: m.id, seq: a.seq, seat, prevSeat: ctx.prevSeat, human: humans.has(seat),
              type: tp, power: pw, bomb: tp === 'bomb' || tp === 'four_kings',
              handLeft: handBefore.length, level });
          }
          if (leadCtx && !leadCtx.human && isNextSeat(leadCtx.seat, seat) &&
              leadCtx.isMin && leadCtx.hasBigger && pw > leadCtx.pw) {
            noTop.push({ m: m.id, seq: a.seq, leader: leadCtx.seat, leadType: leadCtx.tp,
              leadPower: leadCtx.pw, follower: seat, followPower: pw, gap: pw - leadCtx.pw,
              leaderHandLeft: leadCtx.handLen, followerHandLeft: handBefore.length, level: leadCtx.level });
          }
          leadCtx = null;
        }
      } else if (ctx.kind === 'pass') {
        if (leadCtx && isNextSeat(leadCtx.seat, seat)) leadCtx = null;
      }
    };
    const r = cursor.apply(a, i, onBefore);
    if (!r.ok) { ok = false; break; }
  }
  if (!ok) { failed++; continue; }
  replayed++;
}

await import('node:fs').then(fs => fs.writeFileSync(outPath, JSON.stringify({ replayed, failed, noTop, partnerSteal }, null, 1)));
console.log(JSON.stringify({ replayed, failed, noTop: noTop.length, partnerSteal: partnerSteal.length }));
