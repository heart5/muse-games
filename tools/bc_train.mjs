// P2 行为克隆：tier5 老师 → 纯前向策略网（候选打分 + softmax 交叉熵）
//
// 样本 = 集群 --gen 全量记录（GEN_COMPACT=0，每决策一行，含 action 与真实手牌标签）。
// 结构：局面特征（复用 B 线 featB35 的前 17 维局面部） + 候选自身特征 → 每候选打分。
// 标签 = 老师（tier5）实际选择的候选（零噪声）。按局切分防泄漏。
//
// 用法: node tools/bc_train.mjs <数据.jsonl> [epochs=12] [--out data/bc_model.json]
import { readFileSync, writeFileSync, createWriteStream } from 'node:fs';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { enumeratePlays, estimateHands } from '../games/guandan/foundation/enumeration.js';
import { identify } from '../games/guandan/identify.js';
import { buildDeck } from '../games/guandan/rules.js';
import { powerOf } from '../games/guandan/evaluation.js';

const FILE = process.argv[2] || 'data/selfplay_bc_10k.jsonl';
const EPOCHS = Number(process.argv[3] || 12);
const OI = process.argv.indexOf('--out');
const OUT = OI >= 0 ? process.argv[OI + 1] : 'data/bc_model.json';
const MAXCAND = Number(process.env.BC_MAXCAND || 24);   // 每步最多考察候选数（性能）
const MAXSAMPLES = Number(process.env.BC_MAXSAMPLES || 400000);

const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','straight_flush','unknown'];
const BOMB = new Set(['bomb','four_kings','straight_flush']);
const DECKC = new Map();
for (const c of buildDeck()) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }

function parseId(id) {
  if (id.startsWith('joker_')) return { id, rank: id.startsWith('joker_big')?'大':'小', isJoker:true };
  const m = /^([♠♥♣♦])(.+)_(\d+)$/.exec(id);
  return m ? { id, rank: m[2], isJoker:false } : { id, rank: undefined, isJoker:false };
}
// L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径与 evaluation.powerOf 逐字等价（224 例验证）
function counts(cards){const m=new Map();for(const c of cards){const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}

// 局面特征（对手手牌不参与！只用可见信息，保证推理时可用）
function stateFeat(r) {
  const hand = (r.hand||[]).map(parseId);
  const playedC = counts((r.played||[]).map(parseId));
  const myC = counts(hand);
  const outside = new Map(DECKC);
  for (const [k,n] of playedC) outside.set(k,(outside.get(k)||0)-n);
  for (const [k,n] of myC) outside.set(k,(outside.get(k)||0)-n);
  const pp = r.prevPlay ? (r.prevPlay.power||0) : 0;
  let outHigher = 0;
  for (const [k,n] of outside) if (Math.max(0,n)>0 && powerOf(k, r.level) > pp) outHigher += Math.max(0,n);
  const total = (r.hand||[]).length + (r.partner||0) + (r.opponents||[]).reduce((a,b)=>a+b,0);
  return {
    hand, level: r.level, outside,
    f: [
      (r.hand||[]).length/27,
      (r.partner||0)/27,
      ...(r.opponents||[0,0]).map(x=>x/27),
      total/108,
      r.prevPlay ? 1 : 0,
      pp/15,
      r.prevPlay ? Math.min(r.prevPlay.size??1,8)/8 : 0,
      r.lastPlaySeat === (r.seat+2)%4 ? 1 : 0,
      outHigher/20,
      estimateHands(hand, r.level)/10,
    ],
  };
}
// 候选特征
function candFeat(p, idx, st, r) {
  const hand = st.hand, level = st.level;
  const ps = p.cards.map(c => powerOf(c.rank, level));
  const avg = ps.reduce((a,b)=>a+b,0)/ps.length, mx = Math.max(...ps);
  const ids = new Set(p.cards.map(c=>c.id));
  const remain = hand.filter(c => !ids.has(c.id));
  const handsLeft = remain.length ? estimateHands(remain, level) : 0;
  const handsNow = estimateHands(hand, level);
  const isBomb = BOMB.has(p.info.type);
  const lvUsed = p.cards.filter(c => powerOf(c.rank, level) >= 15).length;
  return [
    p.cards.length/8,
    avg/17,
    mx/17,
    (p.info.power||0)/17,
    ...TYPES.map(t => p.info.type===t ? 1 : 0),
    isBomb ? 1 : 0,
    handsNow/10,
    handsLeft/10,
    (handsNow - handsLeft)/10,
    lvUsed/4,
    remain.length/27,
    idx/MAXCAND,
  ];
}
const CAND_DIM = 5 + TYPES.length + 6;
const STATE_DIM = 10;
const HID = Number(process.env.BC_HID || 32);

// ── 读样本 ──
const samples = [];
{
  const rl = createInterface({ input: createReadStream(FILE), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    if (!r.action || !r.hand) continue;
    // 训练样本：只取有候选的决策（pass 也要，作为特殊候选）
    const prevInfo = r.prevPlay ? { ...r.prevPlay, size: r.prevPlay.size ?? 1 } : null;
    let plays;
    try { plays = enumeratePlays((r.hand||[]).map(parseId), r.level, prevInfo); } catch { continue; }
    if (!plays || !plays.length) continue;
    const isPass = r.action.type === 'pass';
    const played = (r.action.cards || []).slice().sort().join('|');
    // 定位老师所选
    let label = -1;
    if (isPass) label = plays.length;   // pass 作为末尾候选
    else {
      for (let i = 0; i < plays.length; i++) {
        if (plays[i].cards.map(c=>c.id).sort().join('|') === played) { label = i; break; }
      }
    }
    if (label < 0) continue;   // 老师动作不在候选集（罕见）
    if (plays.length > MAXCAND) continue;   // 候选过多跳过（性能）
    const st = stateFeat(r);
    const cands = plays.map((p,i) => candFeat(p,i,st,r));
    cands.push([0,0,0,0, ...TYPES.map(()=>0), 0, estimateHands(st.hand, r.level)/10, estimateHands(st.hand,r.level)/10, 0, 0, st.hand.length/27, 1]);  // pass 候选
    samples.push({ gid: r.gameId, sf: st.f, cands, label });
    if (++n >= MAXSAMPLES) break;
  }
  process.stderr.write(`samples=${samples.length}\n`);
}

// 按局切分
const gids=[...new Set(samples.map(s=>s.gid))].sort();
const testSet=new Set(gids.filter((_,i)=>(i*7919)%1000<200));
const train=samples.filter(s=>!testSet.has(s.gid));
const test=samples.filter(s=>testSet.has(s.gid));
console.log(`样本 train=${train.length} test=${test.length} 状态维${STATE_DIM} 候选维${CAND_DIM} 隐层${HID}`);

// ── 网络：score_k = h^T · Wc · c_k（双线性），h = tanh(Ws·state) ──
// 前向：h(HID 维) → 对每个候选先算 v_k = Wc·c_k (HID 维) → score_k = Σ_j h_j v_kj
const rnd=(s=>()=>((s=s*1664525+1013904223)>>>0)/4294967296)(2024);
function init(){ return (rnd()-0.5)*2*Math.sqrt(6/(STATE_DIM+HID)); }
const Ws=Array.from({length:HID},()=>Array.from({length:STATE_DIM},init));
const bs=new Array(HID).fill(0);
// Wc: HID × CAND_DIM（每个隐层单元对每个候选特征的权重）
const Wc=Array.from({length:HID},()=>Array.from({length:CAND_DIM},()=>(rnd()-0.5)*Math.sqrt(6/CAND_DIM)));
const LR0=Number(process.env.BC_LR||0.02);

function project(c){   // 候选 → HID 维
  const v=new Array(HID);
  for(let j=0;j<HID;j++){let z=0;const wj=Wc[j];for(let d=0;d<CAND_DIM;d++)z+=wj[d]*c[d];v[j]=z;}
  return v;
}
function forward(s){
  const h=new Array(HID);
  for(let j=0;j<HID;j++){let z=bs[j];const wj=Ws[j];for(let d=0;d<STATE_DIM;d++)z+=wj[d]*s.sf[d];h[j]=Math.tanh(z);}
  const proj=s.cands.map(project);
  const scores=proj.map(v=>{let z=0;for(let j=0;j<HID;j++)z+=h[j]*v[j];return z;});
  const mx=Math.max(...scores); let sum=0;
  const p=scores.map(z=>{const val=Math.exp(z-mx);sum+=val;return val;});
  return {h, proj, p:p.map(v=>v/sum)};
}

for (let ep=0; ep<EPOCHS; ep++){
  const lr=LR0/(1+ep*0.4);
  for(let i=train.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[train[i],train[j]]=[train[j],train[i]];}
  let tot=0;
  for (const s of train) {
    const {h,proj,p}=forward(s);
    tot += -Math.log(Math.max(p[s.label],1e-9));
    const g=p.map((pi,k)=>pi-(k===s.label?1:0));   // dL/dscore_k
    const nC=s.cands.length;
    // dh = Σ_k g_k · v_k；dv_kj = g_k · h_j
    const dh=new Array(HID).fill(0);
    for(let k=0;k<nC;k++){ if(!g[k]) continue; const v=proj[k]; for(let j=0;j<HID;j++) dh[j]+=g[k]*v[j]; }
    // 更新 Wc：dWc[j][d] = Σ_k g_k · h_j · c_kd
    for(let k=0;k<nC;k++){ if(!g[k]) continue; const c=s.cands[k]; const gk=g[k];
      for(let j=0;j<HID;j++){ const hj=gk*h[j]; if(!hj) continue; const wj=Wc[j];
        for(let d=0;d<CAND_DIM;d++) wj[d]-=lr*hj*c[d];
      }
    }
    // 经 tanh 回传 state 层
    for(let j=0;j<HID;j++){
      const dz=dh[j]*(1-h[j]*h[j]);
      if(Math.abs(dz)<1e-12) continue;
      const wj=Ws[j];
      for(let d=0;d<STATE_DIM;d++) wj[d]-=lr*dz*s.sf[d];
      bs[j]-=lr*dz;
    }
  }
  console.log(`ep${ep+1} loss=${(tot/train.length).toFixed(4)} lr=${lr.toFixed(4)}`);
}

function acc(ss){
  let ok=0;
  for(const s of ss){ const {p}=forward(s); let bi=0; for(let k=1;k<p.length;k++) if(p[k]>p[bi]) bi=k; if(bi===s.label) ok++; }
  return ss.length ? ok/ss.length : 0;
}
console.log(`离线 top-1: train ${(100*acc(train)).toFixed(1)}%  test ${(100*acc(test)).toFixed(1)}%`);
writeFileSync(OUT, JSON.stringify({ Ws, bs, Wc, HID, STATE_DIM, CAND_DIM, TYPES, EPOCHS, trainOn: FILE, at: new Date().toISOString() }, null, 1));
console.log(`模型已存 ${OUT}`);
