// 牌局回放分析器：从 seed 重建手牌，逐手核对并统计 AI / 真人行为
// 用法(node 24): node tools/replay_analyze.mjs [dbPath] [outJson]
import { DatabaseSync } from 'node:sqlite';
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { enumeratePlays } from '../games/guandan/ai.js';
import { canBeat } from '../games/guandan/identify.js';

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
let replayed = 0, failed = 0;
const failSamples = [];

for (const m of matches) {
  const acts = all(`SELECT seq, seat, action, payload FROM match_actions WHERE match_id=? ORDER BY seq`, m.id);
  for (const a of acts) actionTypes.set(a.action, (actionTypes.get(a.action) || 0) + 1);
  if (!acts.length) continue;
  const first = acts.find((a) => a.action === 'play');
  const level = String(m.level_start);

  let g;
  try {
    g = createGame({ seed: m.seed, level, dealerSeat: first.seat, players: [0, 1, 2, 3].map((s) => ({ seat: s, name: `S${s}`, isAI: true })) });
  } catch (e) { failed++; failSamples.push({ id: m.id, err: 'createGame ' + e.message }); continue; }

  // 校验发牌：所有出现过的牌都能在某家手里找到
  const byId = new Map();
  for (const h of g.hands) for (const c of h) byId.set(c.id, c);

  const humansPre = [...(humanSeats.get(m.id) || [])];
  const stats = [0, 1, 2, 3].map((s) => ({
    seat: s, plays: 0, passes: 0, cards: 0, bombs: 0, bombWaste: 0,
    noBlock: 0, partnerLeadPass: 0, leadCount: 0, turns: 0,
  }));
  let ok = true, stepErr = null;

  for (const a of acts) {
    const seat = a.seat;
    if (seat < 0 || seat > 3) { ok = false; stepErr = 'bad seat'; break; }
    if (a.action === 'play') {
      const p = JSON.parse(a.payload || '{}');
      const ids = p.cards || [];
      const cards = ids.map((id) => byId.get(id)).filter(Boolean);
      if (cards.length !== ids.length) { ok = false; stepErr = `unknown card id m${m.id} seq${a.seq}`; break; }
      const st = stats[seat];
      st.plays++; st.cards += cards.length; st.turns++;
      const prev = g.lastPlay ? g.lastPlay.info : null;
      const info = p.info;
      const isBomb = info && (info.type === 'bomb' || info.type === 'four_kings');
      if (isBomb) {
        st.bombs++;
        // 炸弹浪费：存在不用炸弹就能压住的牌型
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
      const r = play(g, seat, cards, 'play');
      if (!r.ok) { ok = false; stepErr = `play ${r.error} m${m.id} seq${a.seq}`; break; }
    } else if (a.action === 'pass') {
      const st = stats[seat];
      st.passes++; st.turns++;
      const prev = g.lastPlay ? g.lastPlay.info : null;
      const prevSeat = g.lastPlaySeat;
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
      const r = play(g, seat, null, 'pass');
      if (!r.ok) { ok = false; stepErr = `pass ${r.error} m${m.id} seq${a.seq}`; break; }
    } else if (a.action === 'tribute' || a.action === 'return') {
      // 进贡/还贡：把牌从 from 移到 to，否则后面用这张牌的人对不上手牌
      const pl2 = JSON.parse(a.payload || '{}');
      const id = pl2.cards?.[0];
      const from = pl2.from, to = pl2.to;
      if (id == null || from == null || to == null) { ok = false; stepErr = 'tribute 缺字段'; break; }
      const src = g.hands[from] || [];
      const idx2 = src.findIndex((c) => c.id === id);
      if (idx2 < 0) { ok = false; stepErr = `tribute 牌不在 ${from} 手里`; break; }
      const [moved] = src.splice(idx2, 1);
      g.hands[to].push(moved);
      byId.set(moved.id, moved);
    } else if (a.action === 'anti_tribute') {
      // 抗贡：无换牌
    } else if (a.action === 'lead') {
      stats[seat].leadCount++;
    }
  }

  if (!ok) { failed++; if (failSamples.length < 8) failSamples.push({ id: m.id, err: stepErr }); continue; }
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

const out = { db: dbPath, matches: matches.length, replayed, failed, actionTypes: Object.fromEntries(actionTypes), failSamples, deals, events };
await import('node:fs').then((fs) => fs.writeFileSync(outPath, JSON.stringify(out, null, 1)));
console.log(JSON.stringify({ matches: matches.length, replayed, failed, actionTypes: Object.fromEntries(actionTypes), failSamples }, null, 1));
