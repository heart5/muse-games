// BC 策略网推理器：供 arena 对战使用（<1ms/决策）
// 与 bc_train.mjs 的特征构造严格同构（这是硬要求——§25 续 8 的教训）。
import { readFileSync, existsSync } from 'node:fs';
import { enumeratePlays, estimateHands } from '../games/guandan/foundation/enumeration.js';
import { buildDeck } from '../games/guandan/rules.js';
import { powerOf } from '../games/guandan/evaluation.js';

const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','straight_flush','unknown'];
const BOMB = new Set(['bomb','four_kings','straight_flush']);
const DECKC = new Map();
for (const c of buildDeck()) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }

export function parseId(id) {
  if (id.startsWith('joker_')) return { id, rank: id.startsWith('joker_big')?'大':'小', isJoker:true };
  const m = /^([♠♥♣♦])(.+)_(\d+)$/.exec(id);
  return m ? { id, rank: m[2], isJoker:false } : { id, rank: undefined, isJoker:false };
}
// L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径与 evaluation.powerOf 逐字等价（224 例验证）
export { powerOf };
function counts(cards){const m=new Map();for(const c of cards){const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}

let MODEL = null;
export function loadModel(p = 'data/bc_model.json') {
  if (MODEL) return MODEL;
  if (!existsSync(p)) throw new Error(`模型不存在: ${p}`);
  MODEL = JSON.parse(readFileSync(p,'utf8'));
  MODEL.MAXCAND = MODEL.MAXCAND || 24;
  return MODEL;
}
export function setModel(m) { MODEL = m; }

// 从 game 构造与训练一致的局面特征
export function stateFeatFromGame(game, seat) {
  const hand = (game.hands[seat]||[]);
  const partner = (seat+2)%4;
  const opps = [(seat+1)%4, (seat+3)%4];
  const played = [];
  for (const h of game.history||[]) if (h.action==='play' && h.cards) for (const c of h.cards) played.push(c.id);
  const playedC = counts(played.map(parseId));
  const myC = counts(hand);
  const outside = new Map(DECKC);
  for (const [k,n] of playedC) outside.set(k,(outside.get(k)||0)-n);
  for (const [k,n] of myC) outside.set(k,(outside.get(k)||0)-n);
  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  const pp = prevInfo ? (prevInfo.power||0) : 0;
  let outHigher = 0;
  for (const [k,n] of outside) if (Math.max(0,n)>0 && powerOf(k, game.level) > pp) outHigher += Math.max(0,n);
  const total = hand.length + (game.hands[partner]||[]).length + opps.reduce((a,s)=>a+(game.hands[s]||[]).length,0);
  return {
    hand, level: game.level, outside,
    f: [
      hand.length/27,
      (game.hands[partner]||[]).length/27,
      ...opps.map(s=>(game.hands[s]||[]).length/27),
      total/108,
      prevInfo ? 1 : 0,
      pp/15,
      // 训练快照 prevPlay 无 size 字段（恒按 1 处理），推理侧对齐取 1，
      // 避免给模型喂分布外输入（§26 P2 特征一致性修正）
      prevInfo ? Math.min(1,8)/8 : 0,
      game.lastPlaySeat === partner ? 1 : 0,
      outHigher/20,
      estimateHands(hand, game.level)/10,
    ],
  };
}
function candFeat(p, idx, st) {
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
    p.cards.length/8, avg/17, mx/17, (p.info.power||0)/17,
    ...TYPES.map(t => p.info.type===t ? 1 : 0),
    isBomb ? 1 : 0, handsNow/10, handsLeft/10, (handsNow-handsLeft)/10,
    lvUsed/4, remain.length/27, idx/24,
  ];
}
// 决策：返回 { action, cards } —— 与 v1/v2 同签名
export function bcDecide(game, seat, tier = 2) {
  const m = loadModel();
  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  let plays;
  try { plays = enumeratePlays(game.hands[seat]||[], game.level, prevInfo); } catch { return { action:'pass' }; }
  if (!plays || !plays.length) return { action:'pass' };
  if (plays.length > 24) plays = plays.slice(0, 24);   // 与训练一致的上限
  const st = stateFeatFromGame(game, seat);
  const HID = m.HID;
  const h = new Array(HID);
  for (let j=0;j<HID;j++){ let z=m.bs[j]; const wj=m.Ws[j]; for(let d=0;d<m.STATE_DIM;d++) z+=wj[d]*st.f[d]; h[j]=Math.tanh(z); }
  const score = (c) => { let s=0; for(let j=0;j<HID;j++){ const wj=m.Wc[j]; let v=0; for(let d=0;d<m.CAND_DIM;d++) v+=wj[d]*c[d]; s+=h[j]*v; } return s; };
  let best = -1, bestS = -Infinity;
  for (let i=0;i<plays.length;i++){ const s=score(candFeat(plays[i], i, st)); if(s>bestS){bestS=s;best=i;} }
  // pass 候选（与训练末尾候选同构）
  const handsNow = estimateHands(st.hand, game.level);
  const passC = [0,0,0,0, ...TYPES.map(()=>0), 0, handsNow/10, handsNow/10, 0, 0, st.hand.length/27, 1];
  const passS = score(passC);
  // 领出方不能 pass（规则约束，非手写策略：AI 必须产出合法动作）
  if (!prevInfo && passS > bestS) return { action:'play', cards: plays[best].cards };
  if (passS > bestS) return { action:'pass' };
  return { action:'play', cards: plays[best].cards };
}
