// B 线共享特征模块：任务B 35维 v2 特征（训练/在线评测严格同源）
// 被 bline_train_mlp.mjs / bline_train_b17v2.mjs / bline_fairbench.mjs 引用。
import { buildDeck } from '../games/guandan/rules.js';
import { powerOf } from '../games/guandan/evaluation.js';
import { parseCardId } from './vnet/replay_features.mjs';

export const ORDER = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
export const RANKS13 = [...ORDER, 'J'];
export const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','pass','unknown'];
export const BDIMS = 35;
const DECKC = new Map();
for (const c of buildDeck()) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }
function counts(cards){const m=new Map();for(const id of cards){const c=parseCardId(id);const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}
// L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径逐字等价（224 例验证）

// rowLike: { prevPlay, hand(명id), level, played, partnerHand, opponentsHands, lastPlaySeat, seat }
export function featB35(r, oppLen, otherOppLen) {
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
