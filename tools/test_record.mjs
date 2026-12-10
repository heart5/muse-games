// 落库验证：临时库跑一局完整对局 + 一局进贡局，检查新字段
import fs from 'node:fs';
const DB = process.argv[2] || '/tmp/test-record.db';
try { fs.unlinkSync(DB); } catch { }
process.env.DB_PATH = DB;

const { lobby } = await import('../platform/ws.js');
const { recordMatch } = await import('../platform/ws.js');
const { decide } = await import('../games/guandan/engines/v1/decision.js');
const { pickTributeCard } = await import('../games/guandan/game.js');
const { play, PHASE, submitTribute } = await import('../games/guandan/game.js');
const db = (await import('../platform/db.js')).default;

function runRound(room) {
  const g = room.game;
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < 800) {
    const seat = g.currentSeat;
    const p = room.seats[seat];
    const mv = decide(g, seat, p?.aiTier ?? room.aiTier);
    const r = play(g, seat, mv.action === 'pass' ? null : mv.cards, mv.action === 'pass' ? 'pass' : 'play');
    if (!r.ok) throw new Error('illegal: ' + r.error);
    steps++;
    if (r.finished) break;
  }
  return steps;
}

// ── 第 1 局：正常对局落库
const room = lobby.create({ host: { userId: 999, name: '测试男' }, level: '2', aiTier: 5 });
room.start(20261129);
const s1 = runRound(room);
room.finishRound();
recordMatch(room);

// ── 第 2 局：进贡局（lastResult 已由 finishRound 写入）
room.start(20261130);
const g2 = room.game;
let guard = 0;
while (g2.phase === PHASE.TRIBUTE && guard++ < 8) {
  const t = g2.tributeTask;
  if (!t) break;
  const hand = g2.hands[t.from];
  const card = t.kind === 'tribute'
    ? pickTributeCard(hand, g2.level)
    : hand.filter((c) => !c.isJoker && String(c.rank) !== String(g2.level)
        && ['2','3','4','5','6','7','8','9','10'].includes(String(c.rank)))
        .sort((x, y) => Number(x.rank) - Number(y.rank))[0];
  const r = submitTribute(g2, t.from, card.id);
  if (!r.ok) throw new Error('tribute: ' + r.error);
}

const m = db.prepare('SELECT id, round_no, tribute, result FROM matches ORDER BY id DESC LIMIT 2').all();
const pl = db.prepare('SELECT seat, user_id, ai_tier, display_name, finish_rank FROM match_players WHERE match_id = ? ORDER BY seat')
  .all(m[m.length - 1].id);
const acts = db.prepare('SELECT action, count(*) c FROM match_actions WHERE match_id = ? GROUP BY action').all(m[m.length - 1].id);

console.log('对局1 步数', s1);
console.log('matches:', m.map((x) => ({ id: x.id, round_no: x.round_no, tribute_len: (JSON.parse(x.tribute || '[]') || []).length })));
console.log('players(局1):', pl);
console.log('actions(局1):', acts);
console.log('局2 阶段', g2.phase, '进贡历史', (g2.history || []).filter((h) => ['tribute', 'return', 'anti_tribute'].includes(h.action)).length,
  '进贡记录', (g2.tributeLog || []).length);
if (g2.phase === PHASE.PLAYING) {
  const r = decide(g2, g2.currentSeat, 3);
  console.log('局2 开局可出牌:', r.action, r.cards?.length ?? 0);
  // 把第 2 局打完并落库，供回放工具验证「进贡局可回放」
  const s2 = runRound(room);
  room.finishRound();
  recordMatch(room);
  const m2 = db.prepare('SELECT id, round_no, tribute FROM matches ORDER BY id DESC LIMIT 1').get();
  console.log('局2 落库: round_no', m2.round_no, '进贡记录', (JSON.parse(m2.tribute || '[]') || []).length, '步数', s2);
}
