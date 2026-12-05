// B 线共享特征模块：任务B 35维 v2 特征（训练/在线评测严格同源）
// 被 bline_train_mlp.mjs / bline_train_b17v2.mjs / bline_fairbench.mjs 引用。
// ⚠️ 本文件与 games/guandan/engines/v2/featB35.js 是同一函数的两份拷贝（引擎需自包含，
// 集群打包只带 games/）。改特征必须两处同步改，并用 tools/_feat_consistency_check.mjs 验证一致。
import { buildDeck } from '../../rules.js';
import * as evaluation from '../../evaluation.js';

// parseCardId 内联（与 tools/vnet/replay_features.mjs 同款正则；引擎自包含）
function parseCardId(id) {
  if (id.startsWith('joker_')) {
    const big = id.startsWith('joker_big');
    return { id, rank: big ? '大' : '小', suit: '王', isJoker: true, isBig: big };
  }
  const m = /^([♠♥♣♦])(.+)_(\d+)$/.exec(id);
  if (m) return { id, rank: m[2], suit: m[1], isJoker: false, isBig: false };
  return { id, rank: undefined, suit: undefined, isJoker: false, isBig: false };
}

export const ORDER = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
export const RANKS13 = [...ORDER, 'J'];
export const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','pass','unknown'];
export const BDIMS = 35;
const DECKC = new Map();
for (const c of buildDeck()) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }
function counts(cards){const m=new Map();for(const id of cards){const c=parseCardId(id);const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}
// 旧量纲兼容别名：王 17/16、级牌 15，缺 15.5 档（rank 字符串入口无法区分红桃级牌）
export function powerOf(rank, level){ return evaluation.powerOf(rank, level); }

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
