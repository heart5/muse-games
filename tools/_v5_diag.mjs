// v5 诊断（分布式）：记录 tier5 每个决策的 source / 手数 / 领先度，定位中局崩盘窗口。
// 分片用法: node tools/_v5_diag.mjs --start 0 --count 40 --out shardA.jsonl
// 合并方按 (seed,swap,step) 去重汇总。
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { writeFileSync } from 'node:fs';
import { estimateHands } from '../games/guandan/foundation/enumeration.js';
for (const t of [1,2,3,4,5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;
// 对齐 _lead_race 的 seedRng
function rng(seed){let a=(seed>>>0)||1;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
const argv = process.argv.slice(2);
function arg(name, def){ const i=argv.indexOf('--'+name); return i>=0 ? argv[i+1] : def; }
const START = Number(arg('start', 0));
const COUNT = Number(arg('count', 80));
const OUT = arg('out', 'diag.jsonl');
const lines = [];
for (let i = START; i < START + COUNT; i++) {
  for (const swap of [false, true]) {
    const tiers = swap ? [3,5,3,5] : [5,3,5,3];
    const seed = 9000 + i * 7;  // 对齐 _lead_race：正反手共用同 seed
    setRng(rng(seed));
    const g = createGame({seed, level:'2', dealerSeat:0, players:[0,1,2,3].map(s=>({seat:s,isAI:true,tier:tiers[s]}))});
    const t5seats = swap ? [1,3] : [0,2];
    const t3seats = swap ? [0,2] : [1,3];
    let step = 0, firstTier = null;
    while (g.phase === PHASE.PLAYING && step < 2000) {
      const seat = g.currentSeat;
      if (!(g.hands[seat]||[]).length) break;
      const tier = tiers[seat];
      // 手数差：对方最快 - 我方最快（正=我方领先）
      const myH = Math.min(...t5seats.map(s=>estimateHands(g.hands[s]||[], g.level)));
      const opH = Math.min(...t3seats.map(s=>estimateHands(g.hands[s]||[], g.level)));
      const lead = opH - myH;
      const beforeCards = Math.min(...t5seats.map(s=>(g.hands[s]||[]).length));
      const mv = decide(g, seat, tier);
      const source = mv.source || (tier===3?'heuristic3':'unknown');
      const res = play(g, seat, mv.cards, mv.action);
      if (!res.ok) break;
      const myH2 = Math.min(...t5seats.map(s=>estimateHands(g.hands[s]||[], g.level)));
      const opH2 = Math.min(...t3seats.map(s=>estimateHands(g.hands[s]||[], g.level)));
      lines.push(JSON.stringify({seed, swap, step, tier, seat, source, action:mv.action,
        lead, leadAfter:opH2-myH2, beforeCards, afterCards:Math.min(...t5seats.map(s=>(g.hands[s]||[]).length))}));
      if (g.finished.length===1 && firstTier===null) firstTier=tiers[g.finished[0]];
      step++;
      if (res.finished) break;
    }
    lines.push(JSON.stringify({seed, swap, event:'gameEnd', firstTier, steps:step}));
  }
}
writeFileSync(OUT, lines.join('\n')+'\n');
console.error(`[${START}+${COUNT}] wrote ${lines.length} lines to ${OUT}`);
