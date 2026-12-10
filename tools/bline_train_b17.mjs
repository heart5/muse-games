// B 线任务B（17维正式版）：对手能否压住上一手。特征含 prevPlay 类型 one-hot + 外部高牌张数。
// 与 tools/bline_fairbench.mjs 的在线特征实现严格同构。
// 用法: node tools/bline_train_b17.mjs <数据.jsonl> [epochs默认20]
import { buildDeck } from '../games/guandan/rules.js';
import { powerOf } from '../games/guandan/evaluation.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { canBeat } from '../games/guandan/identify.js';
import { parseCardId } from './vnet/replay_features.mjs';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const FILE = process.argv[2] || 'data/selfplay_bline_5k.jsonl';
const EPOCHS = Number(process.argv[3] || process.env.BLINE_EPOCHS || 20);
const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','pass','unknown'];
const DECKC = new Map();
for (const c of buildDeck()) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }
function counts(cards){const m=new Map();for(const id of cards){const c=parseCardId(id);const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}
// L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径逐字等价（224 例验证）
function handCanBeat(handIds, info, level){
  if (!handIds.length || !info) return false;
  return enumeratePlays(handIds.map(parseCardId), level, info).some(o=>canBeat(o.info, info));
}
function featB(r, oppLen, otherOppLen, oi) {
  const info = { ...r.prevPlay, size: r.prevPlay.size ?? 1 };
  const typeIdx = TYPES.indexOf(r.prevPlay.type || 'unknown');
  const playedC = counts(r.played||[]), myC = counts(r.hand);
  const outside = new Map(DECKC);
  for (const [k,n] of playedC) outside.set(k,(outside.get(k)||0)-n);
  for (const [k,n] of myC) outside.set(k,(outside.get(k)||0)-n);
  let outHigher = 0;
  for (const [k,n] of outside) if (n>0 && powerOf(k, r.level) > (r.prevPlay.power||0)) outHigher += n;
  return [
    (r.prevPlay.power||0)/15,
    Math.min(info.size??1,8)/8,
    ...TYPES.map((t,i)=>i===typeIdx?1:0),
    oppLen/27,
    otherOppLen/27,
    (r.partnerHand||[]).length/27,
    r.hand.length/27,
    outHigher/20,
  ];
}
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
      samples.push({ gid:r.gameId, f: featB(r, oH[oi].length, oH[1-oi].length, oi), y });
    }
  }
}
const DIMS = 17;
const gids=[...new Set(samples.map(s=>s.gid))].sort();
const test=new Set(gids.filter((_,i)=>(i*7919)%1000<200));
const train=samples.filter(s=>!test.has(s.gid));
const LR0=Number(process.env.BLINE_LR||0.05);  // 0.2 会发散（21万样本震荡，预测偏76%），0.05 收敛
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
  console.log(`任务B(17维): ${nm} n=${e.n} acc ${(100*e.acc).toFixed(1)}% vs 多数类 ${(100*e.base).toFixed(1)}% (lift ${100*(e.acc-e.base)>=0?'+':''}${(100*(e.acc-e.base)).toFixed(1)})  正样本 ${(100*e.pos).toFixed(1)}%  预测有 ${(100*e.predPos).toFixed(1)}%`);
}
// 保存模型供 fairbench/接入用
const { writeFileSync } = await import('node:fs');
writeFileSync('data/bline_model_b17.json', JSON.stringify({ dims:DIMS, w, b, epochs:EPOCHS, trainedOn:FILE, at:new Date().toISOString() }, null, 1));
console.log('模型已存 data/bline_model_b17.json');
