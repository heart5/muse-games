// DAgger 数据生成（§26 P2 失败后的一轮补救）：
// 用当前 net（bcDecide）驱动对弈以产生 net 自己的状态分布，
// 在每个 net 访问的状态上回询 tier5 老师标注正确动作（标准 DAgger）。
// 输出格式与 gen_dataset.mjs 完全一致，可直接混入 bc_train.mjs 重训。
// 用法: node tools/dagger_gen.mjs <局数> <输出.jsonl> 5v5 [--gi-start N]
//   GEN_COMPACT=0 全量记录；老师固定 tier5，mctsBudget=1e9 保证可复现。
import { appendFileSync, writeFileSync } from 'node:fs';
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { identify } from '../games/guandan/identify.js';
import { CFG } from '../games/guandan/engines/v1/decision.js';
import { bcDecide } from './bc_runtime.mjs';

if (process.env.GEN_TIMEBUDGET !== '1') {
  for (const t of [1,2,3,4,5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;
}
const GAMES = Number(process.argv[2] || 500);
const OUT = process.argv[3] || 'data/selfplay_dagger.jsonl';
const COMBO = (process.argv[4] || '5v5').toLowerCase();
const GI_START = (() => { const i = process.argv.indexOf('--gi-start'); return i >= 0 ? Number(process.argv[i+1]) || 0 : 0; })();
const m = /^(\d)v(\d)$/.exec(COMBO);
const TIERS = m ? [Number(m[1]), Number(m[2]), Number(m[1]), Number(m[2])] : [5,5,5,5];

function seedRng(seed) { let a=(seed>>>0)||1; return ()=>{ a=(a+0x6D2B79F5)>>>0; let t=a; t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61); return ((t^(t>>>14))>>>0)/4294967296; }; }

writeFileSync(OUT, '');
const buffer = []; let bufferSize = 0;
function writeLine(o) { buffer.push(JSON.stringify(o)); if (++bufferSize >= 2000) flush(); }
function flush() { if (!buffer.length) return; appendFileSync(OUT, buffer.join('\n')+'\n'); buffer.length=0; bufferSize=0; }
const stats = { games:0, rows:0, errors:0, teacherDiff:0 };

for (let gi0=0; gi0<GAMES; gi0++) {
  const gi = GI_START + gi0;
  const seed = 700000 + gi*13 + TIERS[0]*1000 + TIERS[1]*100;
  setRng(seedRng(seed));
  const level = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'][gi%13];
  const game = createGame({ seed, level, dealerSeat: gi%4,
    players:[0,1,2,3].map(s=>({seat:s,name:'AI'+s,isAI:true,tier:TIERS[s]})) });
  const gameId = `g${gi}`;
  const playedIds = []; const seen = { n:0 }; let steps=0;

  while (game.phase === PHASE.PLAYING && steps < 2000) {
    const seat = game.currentSeat;
    const hand = game.hands[seat] || [];
    if (!hand.length) break;
    const prevPlay = game.lastPlay ? game.lastPlay.info : null;
    const partner = (seat+2)%4;
    const opps = [(seat+1)%4,(seat+3)%4];

    // 同一状态：net 决策（推进游戏）+ tier5 老师标注（训练标签）
    const mvNet = bcDecide(game, seat, 2);
    const mvTeacher = decide(game, seat, 5);   // tier5 老师

    const snapshot = {
      gameId, seed, step: steps, seat, tier: TIERS[seat], level,
      hand: hand.map(c=>c.id),
      prevPlay: prevPlay ? { type:prevPlay.type, power:prevPlay.power } : null,
      lastPlaySeat: game.lastPlaySeat,
      partner: (game.hands[partner]||[]).length,
      opponents: opps.map(s=>(game.hands[s]||[]).length),
      opponentsHands: opps.map(s=>(game.hands[s]||[]).map(c=>c.id)),
      partnerHand: (game.hands[partner]||[]).map(c=>c.id),
      played: playedIds.slice(),
      result: null,
    };
    // 标签用老师的动作（DAgger 核心）
    if (mvTeacher.action === 'pass') snapshot.action = { type:'pass', cards:[] };
    else {
      const info = identify(mvTeacher.cards, level);
      snapshot.action = { type:'play', cards: mvTeacher.cards.map(c=>c.id),
        info: info ? { type:info.type, power:info.power, bombLevel:info.bombLevel??null, size:mvTeacher.cards.length }
                   : { type:'unknown', power:null, size:mvTeacher.cards.length } };
    }
    writeLine(snapshot); stats.rows++;
    if (mvNet.action !== mvTeacher.action || JSON.stringify(mvNet.cards||[]) !== JSON.stringify(mvTeacher.cards||[])) stats.teacherDiff++;

    // 用 net 的动作推进（探索 net 的状态分布）
    const res = play(game, seat, mvNet.action==='pass'?null:mvNet.cards, mvNet.action);
    if (!res.ok) { stats.errors++; break; }
    steps++;
    for (let i=seen.n; i<game.history.length; i++) {
      const h=game.history[i]; if (h.action==='play' && h.cards) for (const c of h.cards) playedIds.push(c.id);
    }
    seen.n = game.history.length;
    if (res.finished) break;
  }
  stats.games++;
  if (stats.games % 100 === 0) { flush(); process.stderr.write(`games=${stats.games} rows=${stats.rows} teacherDiff=${stats.teacherDiff} err=${stats.errors}\n`); }
}
flush();
console.log(`DAgger 生成完成: games=${stats.games} rows=${stats.rows} teacherDiff=${stats.teacherDiff} err=${stats.errors} → ${OUT}`);
