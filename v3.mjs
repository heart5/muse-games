import { createGame, play, PHASE } from './games/guandan/game.js';
import { decide, CFG } from './games/guandan/engines/v1/decision.js';
import { setRng } from './games/guandan/foundation/rng.js';
import { setRolloutPolicy } from './games/guandan/ai_mcts.js';
setRolloutPolicy('tier3');
for (const t of [1,2,3,4,5]) CFG[t].mctsBudget=1e9;
function seedRng(s){let a=(s>>>0)||1;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}
function runGame(seed,tiers){const players=[0,1,2,3].map(s=>({seat:s,name:'P'+s,isAI:true,tier:tiers[s]}));setRng(seedRng(seed));const game=createGame({seed,level:'2',dealerSeat:0,players});let steps=0;while(game.phase===PHASE.PLAYING&&steps<2000){if(game.phase===PHASE.TRIBUTE)break;const seat=game.currentSeat;const mv=decide(game,seat,game.players[seat].tier??tiers[seat]);const res=play(game,seat,mv.cards,mv.action);if(!res.ok)return{err:`${res.error}`};steps++;if(res.finished)break;}return{game,steps};}
function duel(a,b,n){let aWin=0,bWin=0,errs=0;for(let i=0;i<n;i++){const swap=i%2===1;const tiers=swap?[b,a,b,a]:[a,b,a,b];const r=runGame(9000+i*7+a*100+b,tiers);if(!r.game||r.err){errs++;continue;}const w=r.game.result?.winnerSeat;const aSeatsAreEven=!swap;const winnerIsEven=(w===0||w===2);if(winnerIsEven===aSeatsAreEven)aWin++;else bWin++;}return{aWin,bWin,errs,rate:aWin+bWin?aWin/(aWin+bWin):0};}
const N=20;
console.log('=== 强制 tier3 rollout, tier4vs5/tier3vs5/tier3vs4 各 20 局 ===');
for(const [lo,hi] of [[3,5],[4,5],[3,4]]){const r=duel(lo,hi,N);console.log(`tier${lo} vs tier${hi} ${(r.rate*100).toFixed(1)}% ${r.aWin}:${r.bWin} err=${r.errs}`);}
