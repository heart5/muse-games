// B 线任务B 小 MLP：1 隐层（sigmoid→sigmoid），纯 JS。突破线性饱和。
// 输入用 35 维 v2 特征（复用 b17v2 的特征函数，内联复制避免耦合）。
import { buildDeck } from '../games/guandan/rules.js';
import { powerOf } from '../games/guandan/evaluation.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { canBeat } from '../games/guandan/identify.js';
import { parseCardId } from './vnet/replay_features.mjs';
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const FILE = process.argv[2] || 'data/selfplay_bline_5k.jsonl';
const EPOCHS = Number(process.argv[3] || 8);
const H = Number(process.env.MLP_H || 24);
const LR0 = Number(process.env.MLP_LR || 0.08);
const RANKS13 = [...ORDER, 'J'];
const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','pass','unknown'];
const DECKC = new Map();
for (const c of buildDeck()) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }
function counts(cards){const m=new Map();for(const id of cards){const c=parseCardId(id);const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}
// L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径逐字等价（224 例验证）
function handCanBeat(h, info, level){ if(!h.length||!info)return false; return enumeratePlays(h.map(parseCardId),level,info).some(o=>canBeat(o.info,info)); }
function feat(r, oppLen, otherOppLen) {
  const info = { ...r.prevPlay, size: r.prevPlay.size ?? 1 };
  const typeIdx = TYPES.indexOf(r.prevPlay.type || 'unknown');
  const playedC = counts(r.played||[]), myC = counts(r.hand);
  const outside = new Map(DECKC);
  for (const [k,n] of playedC) outside.set(k,(outside.get(k)||0)-n);
  for (const [k,n] of myC) outside.set(k,(outside.get(k)||0)-n);
  const pp = r.prevPlay.power||0;
  let outHigher = 0, outHigherCnt = 0, outSingleHigher = 0, outPairHigher = 0, outTripleHigher = 0;
  for (const [k,n] of outside) {
    const nn = Math.max(0, n);
    if (nn === 0) continue;
    const pw = powerOf(k, r.level);
    if (pw > pp) { outHigher += nn; outHigherCnt++; outSingleHigher += Math.min(nn,2); if (nn>=2) outPairHigher++; if (nn>=3) outTripleHigher++; }
  }
  return [
    pp/15, Math.min(info.size??1,8)/8,
    ...TYPES.map((t,i)=>i===typeIdx?1:0),
    oppLen/27, otherOppLen/27, (r.partnerHand||[]).length/27, r.hand.length/27,
    outHigher/20,
    ...RANKS13.map(k => Math.max(0, outside.get(k)||0)/2),
    outSingleHigher/8, outPairHigher/13, outTripleHigher/13,
    (oppLen/27)*(outHigher/20), (oppLen/27)*(outHigherCnt/15),
    r.lastPlaySeat === (r.seat+2)%4 ? 1 : 0,
    pp >= 15 ? 1 : 0,
    (info.size??1) >= 5 ? 1 : 0,
  ];
}
const DIMS = 35;
const samples = [];
{
  const rl = createInterface({ input: createReadStream(FILE), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    const oH = r.opponentsHands||[];
    if (oH.length!==2 || !r.prevPlay || r.lastPlaySeat===r.seat || r.lastPlaySeat===(r.seat+2)%4) continue;
    for (let oi=0; oi<2; oi++) {
      if (!oH[oi].length) continue;
      const y = handCanBeat(oH[oi], {...r.prevPlay, size: r.prevPlay.size ?? 1}, r.level)?1:0;
      samples.push({ gid:r.gameId, f: feat(r, oH[oi].length, oH[1-oi].length), y });
    }
  }
}
console.log(`samples=${samples.length} dims=${DIMS} hidden=${H} epochs=${EPOCHS} lr0=${LR0}`);
const gids=[...new Set(samples.map(s=>s.gid))].sort();
const test=new Set(gids.filter((_,i)=>(i*7919)%1000<200));
const train=samples.filter(s=>!test.has(s.gid));
// Xavier init
const rnd=(s=>()=>((s=s*1664525+1013904223)>>>0)/4294967296)(777);
const W1=Array.from({length:H},()=>Array.from({length:DIMS},()=>(rnd()-0.5)*Math.sqrt(6/DIMS)));
const b1=new Array(H).fill(0);
const W2=new Array(H).fill(0).map(()=>(rnd()-0.5)*Math.sqrt(6/H));
let b2=0;
const sig=x=>1/(1+Math.exp(-x));
for (let ep=0; ep<EPOCHS; ep++){
  const lr=LR0/(1+ep*0.5);
  for(let i=train.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[train[i],train[j]]=[train[j],train[i]];}
  let loss=0;
  for(const s of train){
    // forward
    const h=new Array(H);
    for(let j=0;j<H;j++){let z=b1[j];const wj=W1[j];for(let d=0;d<DIMS;d++)z+=wj[d]*s.f[d];h[j]=sig(z);}
    let z2=b2; for(let j=0;j<H;j++) z2+=W2[j]*h[j];
    const p=sig(z2);
    loss+=-(s.y*Math.log(p+1e-9)+(1-s.y)*Math.log(1-p+1e-9));
    // backward
    const g2=p-s.y;
    for(let j=0;j<H;j++) W2[j]-=lr*g2*h[j];
    b2-=lr*g2;
    for(let j=0;j<H;j++){
      const gj=g2*W2[j]*h[j]*(1-h[j]);
      const wj=W1[j];
      for(let d=0;d<DIMS;d++) wj[d]-=lr*gj*s.f[d];
      b1[j]-=lr*gj;
    }
  }
  console.log(`ep${ep+1} loss=${(loss/train.length).toFixed(4)} lr=${lr.toFixed(3)}`);
}
function ev(ss){
  let c=0,pos=0,predPos=0;
  for(const s of ss){
    const h=new Array(H);
    for(let j=0;j<H;j++){let z=b1[j];const wj=W1[j];for(let d=0;d<DIMS;d++)z+=wj[d]*s.f[d];h[j]=sig(z);}
    let z2=b2; for(let j=0;j<H;j++) z2+=W2[j]*h[j];
    const said=sig(z2)>=0.5;
    if(said===(s.y===1))c++; if(s.y===1)pos++; if(said)predPos++;
  }
  const base=Math.max(pos/ss.length,1-pos/ss.length);
  return {n:ss.length,acc:c/ss.length,base,predPos:predPos/ss.length,pos:pos/ss.length};
}
for (const [nm,ss] of [['train',train],['test',samples.filter(s=>test.has(s.gid))]]){
  const e=ev(ss);
  console.log(`任务B(MLP${H}): ${nm} n=${e.n} acc ${(100*e.acc).toFixed(1)}% vs 多数类 ${(100*e.base).toFixed(1)}% (lift ${100*(e.acc-e.base)>=0?'+':''}${(100*(e.acc-e.base)).toFixed(1)})  正样本 ${(100*e.pos).toFixed(1)}%  预测有 ${(100*e.predPos).toFixed(1)}%`);
}
writeFileSync('data/bline_model_mlp.json', JSON.stringify({ dims:DIMS, hidden:H, W1, b1, W2, b2, epochs:EPOCHS, lr0:LR0, trainedOn:FILE, at:new Date().toISOString() }, null, 1));
console.log('模型已存 data/bline_model_mlp.json');
