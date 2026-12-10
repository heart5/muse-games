// tier5 输局的终局画像：谁先走完、tier5 两人分别第几名
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
for (const t of [1,2,3,4,5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;
function seedRng(seed){let a=(seed>>>0)||1;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
const stats={win:0,loss:0};
const rankDist={}; // 't5头游' 分布
const lossProfiles={};
for(let i=0;i<80;i++){
  for(const swap of [false,true]){
    const tiers=swap?[3,5,3,5]:[5,3,5,3];
    const seed=9000+i*7+(swap?1:0);
    setRng(seedRng(seed));
    const g=createGame({seed,level:'2',dealerSeat:0,players:[0,1,2,3].map(s=>({seat:s,isAI:true,tier:tiers[s]}))});
    let step=0;
    while(g.phase===PHASE.PLAYING&&step<2000){
      const seat=g.currentSeat; if(!(g.hands[seat]||[]).length)break;
      const mv=decide(g,seat,tiers[seat]);
      const res=play(g,seat,mv.cards,mv.action); if(!res.ok)break;
      step++; if(res.finished)break;
    }
    const fr=g.finishRank||{};
    const t5seats=swap?[1,3]:[0,2];
    const ranks=t5seats.map(s=>fr[s]||9);
    const key=ranks.slice().sort().join('-');
    const won=Math.min(...ranks)===1;
    stats[won?'win':'loss']++;
    rankDist[key]=(rankDist[key]||0)+1;
    if(!won) lossProfiles[key]=(lossProfiles[key]||0)+1;
  }
}
console.log('总局数',stats.win+stats.loss,'t5胜',stats.win,`(${(100*stats.win/(stats.win+stats.loss)).toFixed(1)}%)`);
console.log('\n名次组合分布(两人名次排序):');
for(const [k,v] of Object.entries(rankDist).sort((a,b)=>b[1]-a[1])) console.log(' ',k,v);
console.log('\n仅负局:');
for(const [k,v] of Object.entries(lossProfiles).sort((a,b)=>b[1]-a[1])) console.log(' ',k,v);
