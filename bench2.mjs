import { createGame, play, PHASE } from './games/guandan/game.js';
import { decide } from './games/guandan/engines/v1/decision.js';
import { setRng } from './games/guandan/foundation/rng.js';
function seedRng(s){let a=(s>>>0)||1;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
for (const tier of [4,5]) {
  setRng(seedRng(1));
  const players=[0,1,2,3].map(s=>({seat:s,name:'P'+s,isAI:true,tier}));
  const game=createGame({seed:1,level:'2',dealerSeat:0,players});
  let steps=0, t0=Date.now(), maxStepMs=0;
  while(game.phase===PHASE.PLAYING && steps<2000){
    const seat=game.currentSeat;
    const s0=Date.now();
    const mv=decide(game,seat,tier);
    const dt=Date.now()-s0; if(dt>maxStepMs)maxStepMs=dt;
    const res=play(game,seat,mv.cards,mv.action);
    if(!res.ok){console.log('ERR',seat,mv,res);break;}
    steps++; if(res.finished)break;
  }
  console.log(`tier${tier}: steps=${steps} 总耗时=${(Date.now()-t0)}ms 单步峰值=${maxStepMs}ms`);
}
