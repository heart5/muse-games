// 决定性分析：头游之争。谁先走完、tier5 离头游差几手、在哪个阶段被反超。
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
for (const t of [1,2,3,4,5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;
function seedRng(seed){let a=(seed>>>0)||1;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
// 每局记录：第一个走完者的档位、tier5 最小剩余手牌随 step 的曲线
const winnerTier={3:0,5:0};
const curves={win:[],loss:[]};
let wins=0,total=0;
for(let i=0;i<80;i++){
  for(const swap of [false,true]){
    const tiers=swap?[3,5,3,5]:[5,3,5,3];
    const seed=9000+i*7+(swap?1:0);
    setRng(seedRng(seed));
    const g=createGame({seed,level:'2',dealerSeat:0,players:[0,1,2,3].map(s=>({seat:s,isAI:true,tier:tiers[s]}))});
    const t5seats=swap?[1,3]:[0,2];
    const t3seats=swap?[0,2]:[1,3];
    const curve=[];
    let step=0, firstTier=null;
    while(g.phase===PHASE.PLAYING&&step<2000){
      const seat=g.currentSeat; if(!(g.hands[seat]||[]).length)break;
      const mv=decide(g,seat,tiers[seat]);
      const res=play(g,seat,mv.cards,mv.action); if(!res.ok)break;
      const min5=Math.min(...t5seats.map(s=>(g.hands[s]||[]).length));
      const min3=Math.min(...t3seats.map(s=>(g.hands[s]||[]).length));
      curve.push({step,min5,min3});
      if(g.finished.length===1&&firstTier===null) firstTier=tiers[g.finished[0]];
      step++; if(res.finished)break;
    }
    const won=firstTier===5;
    total++; if(won)wins++;
    if(firstTier!==null)winnerTier[firstTier]++;
    // 规范化曲线：按进度百分比采样 min5-min3（正=领先）
    const L=curve.length;
    if(L>0){
      const norm=[];
      for(const p of [0.1,0.25,0.5,0.75,0.9]){
        const c=curve[Math.floor(L*p)];
        norm.push(c.min3-c.min5); // 正= tier5 手牌更少=领先
      }
      curves[won?'win':'loss'].push(norm);
    }
  }
}
console.log('总局数',total,'tier5头游',wins,`(${(100*wins/total).toFixed(1)}%)`,'头游归属',winnerTier);
console.log('\n=== tier5 领先度曲线（min3手牌 - min5手牌，正=领先）');
const pts=[0.1,0.25,0.5,0.75,0.9];
for(const key of ['win','loss']){
  const arr=curves[key];
  const avg=pts.map((_,i)=>arr.reduce((s,c)=>s+c[i],0)/arr.length);
  console.log(key.padEnd(5), pts.map((p,i)=>`${p}:${avg[i].toFixed(2)}`).join('  '));
}
// 头游时的剩余手牌差：tier5 输时，对手走完时 tier5 还剩几张
import { writeFileSync } from 'node:fs';
