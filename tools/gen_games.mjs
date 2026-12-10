// 生成对局并落库：用于给回放分析器提供样本
// node tools/gen_games.mjs <tier> <局数> [dbPath] [seedBase]
import fs from 'node:fs';
const tier = Number(process.argv[2] || 5);
const M = Number(process.argv[3] || 12);
const DB = process.argv[4] || `/tmp/gen-t${tier}.db`;
const SEED = Number(process.argv[5] || 50000);
try { fs.unlinkSync(DB); } catch { }
process.env.DB_PATH = DB;

const { lobby, recordMatch } = await import('../platform/ws.js');
const { decide } = await import('../games/guandan/engines/v1/decision.js');
const { play, PHASE } = await import('../games/guandan/game.js');

for (let i = 0; i < M; i++) {
  const room = lobby.create({ host: { userId: 100 + i, name: '生成' }, level: '2', aiTier: tier });
  room.start(SEED + i);
  const g = room.game;
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < 800) {
    const seat = g.currentSeat;
    const mv = decide(g, seat, room.seats[seat]?.aiTier ?? tier);
    const r = play(g, seat, mv.action === 'pass' ? null : mv.cards, mv.action === 'pass' ? 'pass' : 'play');
    if (!r.ok) throw new Error(`illegal ${r.error}`);
    steps++;
    if (r.finished) break;
  }
  room.finishRound();
  recordMatch(room);
  lobby.remove?.(room.id);
}
console.log(`tier${tier} 生成 ${M} 局 → ${DB}`);
