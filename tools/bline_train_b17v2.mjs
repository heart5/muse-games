// B 线任务B 特征深化版：17维 → 35维
// 新增信号（全部只来自可见信息，不读任何未公开状态）：
//  1) 外部各点数余量完整分布（13 rank + 王，各归一化）——16 维
//  2) 外部「能压住当前牌型的具体形态」计数：
//     对 single/pair/triple：外部有多少个更大的同型组合——3 维
//  3) 对手手牌数 × 外部余量交互（对手越少+外部大牌越少 → 越难压）——2 维
//  4) 上家类型序数、是否队友出牌、级牌/王在上一手——3 维
// 用法: node tools/bline_train_b17v2.mjs <数据.jsonl> [epochs=25]
import { buildDeck } from '../games/guandan/rules.js';
import { powerOf } from '../games/guandan/evaluation.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { canBeat } from '../games/guandan/identify.js';
import { parseCardId } from './vnet/replay_features.mjs';
import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const FILE = process.argv[2] || 'data/selfplay_bline_5k.jsonl';
const EPOCHS = Number(process.argv[3] || process.env.BLINE_EPOCHS || 25);
const LR0 = Number(process.env.BLINE_LR || 0.05);
const RANKS13 = [...ORDER, 'J'];   // J 代指王
const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','pass','unknown'];
const DECKC = new Map();
for (const c of buildDeck()) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }
function counts(cards){const m=new Map();for(const id of cards){const c=parseCardId(id);const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}
// L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径逐字等价（224 例验证）
function handCanBeat(h, info, level){ if(!h.length||!info)return false; return enumeratePlays(h.map(parseCardId),level,info).some(o=>canBeat(o.info,info)); }

function feat(r, oppLen, otherOppLen, oi) {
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
    if (pw > pp) { outHigher += nn; outHigherCnt++; }
    if (pw > pp) {
      outSingleHigher += Math.min(nn,2);       // 外部可组更大单张的近似
      if (nn >= 2) outPairHigher++;
      if (nn >= 3) outTripleHigher++;
    }
  }
  const f = [
    // ── 原 17 维 ──
    pp/15,
    Math.min(info.size??1,8)/8,
    ...TYPES.map((t,i)=>i===typeIdx?1:0),
    oppLen/27,
    otherOppLen/27,
    (r.partnerHand||[]).length/27,
    r.hand.length/27,
    outHigher/20,
    // ── 新 1)：外部各点数余量完整分布（16）──
    ...RANKS13.map(k => Math.max(0, outside.get(k)||0) / 2),
    // ── 新 2)：外部更大同型组合计数（3）──
    outSingleHigher/8, outPairHigher/13, outTripleHigher/13,
    // ── 新 3)：交互（2）──
    (oppLen/27) * (outHigher/20),
    (oppLen/27) * (outHigherCnt/15),
    // ── 新 4)：上一手属性（3）──
    r.lastPlaySeat === (r.seat+2)%4 ? 1 : 0,   // 上手是队友（负相关：队友大牌对手难压？反向信号）
    pp >= 15 ? 1 : 0,                          // 上一手是级牌以上
    (info.size??1) >= 5 ? 1 : 0,               // 上一手是大牌型（5+张）
  ];
  return f;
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
      samples.push({ gid:r.gameId, f: feat(r, oH[oi].length, oH[1-oi].length, oi), y });
    }
  }
}
console.log(`samples=${samples.length} dims=${DIMS} epochs=${EPOCHS} lr0=${LR0}`);
const gids=[...new Set(samples.map(s=>s.gid))].sort();
const test=new Set(gids.filter((_,i)=>(i*7919)%1000<200));
const train=samples.filter(s=>!test.has(s.gid));
const w=new Array(DIMS).fill(0); let b=0;
for (let ep=0; ep<EPOCHS; ep++){
  const lr=LR0/(1+ep*0.4);
  for(let i=train.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[train[i],train[j]]=[train[j],train[i]];}
  for(const s of train){let z=b;for(let d=0;d<DIMS;d++)z+=w[d]*s.f[d];const p=1/(1+Math.exp(-z));const g=p-s.y;for(let d=0;d<DIMS;d++)w[d]-=lr*g*s.f[d];b-=lr*g;}
}
function ev(ss){
  let c=0,pos=0,predPos=0;
  for(const s of ss){let z=b;for(let d=0;d<DIMS;d++)z+=w[d]*s.f[d];const said=(1/(1+Math.exp(-z)))>=0.5;if(said===(s.y===1))c++;if(s.y===1)pos++;if(said)predPos++;}
  const base=Math.max(pos/ss.length,1-pos/ss.length);
  return {n:ss.length,acc:c/ss.length,base,predPos:predPos/ss.length,pos:pos/ss.length};
}
for (const [nm,ss] of [['train',train],['test',samples.filter(s=>test.has(s.gid))]]){
  const e=ev(ss);
  console.log(`任务B(35维v2): ${nm} n=${e.n} acc ${(100*e.acc).toFixed(1)}% vs 多数类 ${(100*e.base).toFixed(1)}% (lift ${100*(e.acc-e.base)>=0?'+':''}${(100*(e.acc-e.base)).toFixed(1)})  正样本 ${(100*e.pos).toFixed(1)}%  预测有 ${(100*e.predPos).toFixed(1)}%`);
}
writeFileSync('data/bline_model_b17v2.json', JSON.stringify({ dims:DIMS, w, b, epochs:EPOCHS, lr0:LR0, trainedOn:FILE, at:new Date().toISOString(), note:'v2 特征深化：+外部点数分布16维+同型计数3+交互2+上一手3' }, null, 1));
console.log('模型已存 data/bline_model_b17v2.json');
