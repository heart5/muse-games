// 牌局回放分析器：从 seed 重建手牌，逐手核对并统计 AI / 真人行为
// 用法(node 24): node tools/replay_analyze.mjs [dbPath] [outJson]
import { DatabaseSync } from 'node:sqlite';
import { PHASE } from '../games/guandan/game.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { canBeat } from '../games/guandan/identify.js';
import { inferLevel, inferDealer, levelRank } from '../games/guandan/actions.js';
import { createReplay, ReplayCursor } from '../games/guandan/replay.js';

const dbPath = process.argv[2] || '/home/baiyefeng/Codebase/muse-games/data/muse.db';
const outPath = process.argv[3] || '/tmp/replay-out.json';
const db = new DatabaseSync(dbPath, { readOnly: true });
const all = (s, ...p) => db.prepare(s).all(...p);

const matches = all(`SELECT id, game, room_id, started_at, seed, level_start, result
                     FROM matches ORDER BY id`);
const humanSeats = new Map(); // match_id -> Set(seat)
for (const r of all(`SELECT match_id, seat, user_id FROM match_players WHERE user_id IS NOT NULL`)) {
  if (!humanSeats.has(r.match_id)) humanSeats.set(r.match_id, new Set());
  humanSeats.get(r.match_id).add(r.seat);
}

const actionTypes = new Map();
const deals = [];
const events = [];
const levelFixes = [];
let replayed = 0, failed = 0;
const failSamples = [];

for (const m of matches) {
  const acts = all(`SELECT seq, seat, action, payload FROM match_actions WHERE match_id=? ORDER BY seq`, m.id);
  for (const a of acts) actionTypes.set(a.action, (actionTypes.get(a.action) || 0) + 1);
  if (!acts.length) continue;
  // 先出者推断（L0 共享）：有进贡 → 进贡方；否则第一条 play 的座位。
  // 抗贡原逻辑亦保持 firstPlay 座位（inferDealer 不显式处理 anti，结果一致）。
  const dealer = inferDealer(acts);
  // 级牌还原，三级策略：
  //   1) 从动作日志反推（power===LEVEL_CARD_VALUE 的普通牌型，其 rank 必定是级牌）——最可靠
  //   2) level_start（2026-11-30 起已修复编码；旧数据 J/Q/K/A 曾错记成 2）
  //   3) 兜底 2
  const recordedLevel = levelRank(m.level_start);
  const inferred = inferLevel(acts);
  const level = inferred || recordedLevel;
  if (inferred && inferred !== recordedLevel) {
    levelFixes.push({ id: m.id, recorded: recordedLevel, inferred });
  }

  let g, byId, cursor;
  try {
    ({ game: g, byId } = createReplay({ seed: m.seed, level, dealerSeat: dealer,
      players: [0, 1, 2, 3].map((s) => ({ seat: s, name: `S${s}`, isAI: true })) }));
    cursor = new ReplayCursor(g, byId, acts);
  } catch (e) { failed++; failSamples.push({ id: m.id, err: 'createGame ' + e.message }); continue; }

  const humansPre = [...(humanSeats.get(m.id) || [])];
  const stats = [0, 1, 2, 3].map((s) => ({
    seat: s, plays: 0, passes: 0, cards: 0, bombs: 0, bombWaste: 0,
    noBlock: 0, partnerLeadPass: 0, leadCount: 0, turns: 0,
  }));
  let ok = true, stepErr = null;

  for (let i = 0; i < acts.length; i++) {
    const a = acts[i];
    const seat = a.seat;
    // 所有统计/事件在 game 推进之前采集，与原实现逐字等价
    const onBefore = (ctx) => {
      if (ctx.kind === 'play') {
        const st = stats[seat];
        st.plays++; st.cards += ctx.cards.length; st.turns++;
        const { prev, info, cards } = ctx;
        if (ctx.isBomb) {
          st.bombs++;
          if (prev) {
            const alt = enumeratePlays(g.hands[seat], g.level, prev)
              .filter((x) => x.info.type !== 'bomb' && x.info.type !== 'four_kings' && canBeat(x.info, prev))
              .sort((a2, b2) => a2.info.power - b2.info.power)[0];
            if (alt) {
              st.bombWaste++;
              if (events.length < 400) events.push({ kind: 'bomb_waste', m: m.id, seq: a.seq, seat, human: humansPre.includes(seat),
                prev: prev.type + '/' + prev.power, used: cards.map((c) => c.rank + c.suit).join(''), alt: alt.cards.map((c) => c.rank + c.suit).join(''),
                handLeft: g.hands[seat].length });
            }
          }
        }
      } else if (ctx.kind === 'pass') {
        const st = stats[seat];
        st.passes++; st.turns++;
        const { prev, prevSeat } = ctx;
        if (prev && prevSeat != null) {
          const partner = (seat + 2) % 4;
          const oppHand = g.hands[prevSeat] ? g.hands[prevSeat].length : 99;
          const canBlock = enumeratePlays(g.hands[seat], g.level, prev)
            .some((x) => x.info.type !== 'bomb' && x.info.type !== 'four_kings' && canBeat(x.info, prev));
          if (prevSeat === partner) st.partnerLeadPass++;
          else if (canBlock && oppHand <= 8) {
            st.noBlock++;
            if (events.length < 400) events.push({ kind: 'no_block', m: m.id, seq: a.seq, seat, human: humansPre.includes(seat),
              prev: (prev.type + '/' + prev.power), oppLeft: oppHand, handLeft: g.hands[seat].length });
          }
        }
      } else if (ctx.kind === 'lead') {
        stats[seat].leadCount++;
      }
    };
    const r = cursor.apply(a, i, onBefore);
    if (!r.ok) { ok = false; stepErr = `${r.err} m${m.id} seq${a.seq}`; break; }
  }

  if (!ok) {
    failed++;
    // 分类：老局（round_no=0）且无进贡动作 → 进贡换牌信息缺失，原理上不可回放
    const hasTrib = acts.some((x) => x.action === 'tribute' || x.action === 'return' || x.action === 'anti_tribute');
    const legacyTrib = !hasTrib && (m.round_no === 0 || m.round_no == null);
    failSamples.push({ id: m.id, err: stepErr, legacyTributeMissing: legacyTrib });
    continue;
  }
  replayed++;

  let ranks = null;
  try { ranks = m.result ? JSON.parse(m.result).ranks : null; } catch { }
  const rankMatch = ranks ? [0, 1, 2, 3].every((s) => Number(ranks[s]) === (g.finishRank[s] || 0)) : null;
  const humans = humansPre;
  deals.push({
    id: m.id, room: m.room_id, at: m.started_at, seed: m.seed, level: m.level_start,
    ended: g.phase === PHASE.FINISHED, rankMatch, humans,
    ranks: g.finishRank, result: m.result ? JSON.parse(m.result) : null,
    handsLeft: g.hands.map((h) => h.length),
    stats: stats.map((s) => ({ ...s, human: humans.includes(s.seat) })),
  });
}

const out = { db: dbPath, matches: matches.length, replayed, failed, actionTypes: Object.fromEntries(actionTypes), failSamples, deals, events, levelFixes };
await import('node:fs').then((fs) => fs.writeFileSync(outPath, JSON.stringify(out, null, 1)));
const legacyMissing = failSamples.filter((f) => f.legacyTributeMissing).length;
console.log(JSON.stringify({
  matches: matches.length, replayed, failed,
  failedLegacyTributeMissing: legacyMissing,
  failedOther: failed - legacyMissing,
  levelFixes: levelFixes.length,
  actionTypes: Object.fromEntries(actionTypes),
  failSamples: failSamples.filter((f) => !f.legacyTributeMissing),
}, null, 1));
