// 重新跑一次，但这次只关注：势能变化最大（掉得最狠）的那些步，是什么 source、在哪个阶段
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
for (const t of [1,2,3,4,5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;
function seedRng(seed){let a=(seed>>>0)||1;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
const potential=(g)=>((g.hands[1]||[]).length+(g.hands[3]||[]).length)-((g.hands[0]||[]).length+(g.hands[2]||[]).length);
const tiers=[5,3,5,3];
const worst=[]; const good=[];
for(let i=0;i<40;i++){
  setRng(seedRng(9000+i*7));
  const g=createGame({seed:9000+i*7,level:'2',dealerSeat:0,players:[0,1,2,3].map(s=>({seat:s,isAI:true,tier:tiers[s]}))});
  let step=0;
  while(g.phase===PHASE.PLAYING&&step<2000){
    const seat=g.currentSeat; if(!(g.hands[seat]||[]).length)break;
    const before=potential(g);
    const hand=(g.hands[seat]||[]).length;
    const mv=decide(g,seat,tiers[seat]);
    const src=mv.source||'heuristic3';
    const res=play(g,seat,mv.cards,mv.action); if(!res.ok)break;
    const delta=potential(g)-before;
    if(seat===0||seat===2){ // tier5 视角
      const rec={seed:9000+i*7,step,src,hand,before,delta};
      if(delta<=-2) worst.push(rec);
      if(delta>=2) good.push(rec);
    }
    step++; if(res.finished)break;
  }
}
function report(name,arr){
  console.log('\n===',name,'共',arr.length,'步');
  const bySrc={}; for(const r of arr){bySrc[r.src]=(bySrc[r.src]||0)+1;}
  console.log('来源:',Object.entries(bySrc).sort((a,b)=>b[1]-a[1]).map(([k,v])=>`${k}:${v}`).join(' '));
  const byHand={}; for(const r of arr){const k=r.hand<=8?'残局':r.hand<=16?'中局':'开局';byHand[k]=(byHand[k]||0)+1;}
  console.log('阶段:',JSON.stringify(byHand));
  console.log('样本:',arr.slice(0,5).map(r=>`${r.src}(手${r.hand},δ${r.delta})`).join(' '));
}
report('tier5 掉势能≥2 的步',worst);
report('tier5 涨势能≥2 的步',good);
