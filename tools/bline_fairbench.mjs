// B 线同口径公平对比：真实对局采样评估点，三方同台
//   1) 手工信念（粒子滤波 probOpponentCanBeat）
//   2) 学习模型（bline 任务B同特征，在线算特征 + LR 前向）
//   3) 多数类基线
// 真值 = 对手真实手牌 + canBeat（belief_bench 同口径，铁律8）。
// 采样口径复刻 belief_bench：每个决策前，取张数最多的一手领出候选，问两家对手能否压住。
// 用法: node tools/bline_fairbench.mjs [局数=100] [模型权重.json 可省→现训]
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { createBelief, updateBelief, probOpponentCanBeat } from '../games/guandan/foundation/belief.js';
import { identify, canBeat } from '../games/guandan/identify.js';
import { parseCardId } from './vnet/replay_features.mjs';
import { featB35, BDIMS } from './bline_feat.mjs';
import { buildDeck } from '../games/guandan/rules.js';
import { powerOf } from '../games/guandan/evaluation.js';
import { readFileSync } from 'node:fs';

for (const t of [1,2,3,4,5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;

const N = Number(process.argv[2] || 100);
const TYPES = ['single','pair','triple','straight','consecutive_pairs','plate','bomb','four_kings','pass','unknown'];
const DECK = buildDeck();
const DECKC = new Map();
for (const c of DECK) { const k = c.isJoker?'J':c.rank; DECKC.set(k,(DECKC.get(k)||0)+1); }
function counts(cards){const m=new Map();for(const id of cards){const c=parseCardId(id);const k=c.isJoker?'J':c.rank;m.set(k,(m.get(k)||0)+1);}return m;}
// L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径逐字等价（224 例验证）
function handCanBeat(hand, info, level){ // hand = card objects
  if (!hand || !hand.length || !info) return false;
  return enumeratePlays(hand, level, info).some(o=>canBeat(o.info, info));
}
// 学习模型特征（与 bline_train 任务B 17 维一致）—— 在线版
function featB(rowLike, oppHandIds, oi) {
  const { prevPlay, hand, level, played, partnerHand, opponentsHands } = rowLike;
  const info = { ...prevPlay, size: prevPlay.size ?? 1 };
  const typeIdx = TYPES.indexOf(prevPlay.type || 'unknown');
  const playedC = counts(played||[]), myC = counts(hand);
  const outside = new Map(DECKC);
  for (const [k,n] of playedC) outside.set(k,(outside.get(k)||0)-n);
  for (const [k,n] of myC) outside.set(k,(outside.get(k)||0)-n);
  let outHigher = 0;
  for (const [k,n] of outside) if (n>0 && powerOf(k, level) > (prevPlay.power||0)) outHigher += n;
  return [
    (prevPlay.power||0)/15,
    Math.min(info.size??1,8)/8,
    ...TYPES.map((t,i)=>i===typeIdx?1:0),
    oppHandIds.length/27,
    (opponentsHands[1-oi]||[]).length/27,
    (partnerHand||[]).length/27,
    hand.length/27,
    outHigher/20,
  ];
}
// 在线 rowLike 构造：从 game 状态提取与训练时同口径的可见信息
function rowLikeFrom(game, seat, oppHands) {
  const partner = (seat+2)%4;
  const opps = [(seat+1)%4, (seat+3)%4];
  const played = [];
  for (const h of game.history) if (h.action==='play' && h.cards) for (const c of h.cards) played.push(c.id);
  return {
    seat, level: game.level,
    hand: game.hands[seat].map(c=>c.id),
    prevPlay: game.lastPlay ? {...game.lastPlay.info} : null,
    lastPlaySeat: game.lastPlaySeat,
    played,
    partnerHand: game.hands[partner].map(c=>c.id),
    opponentsHands: opps.map(s=>game.hands[s].map(c=>c.id)),
    opps,
  };
}

// ── 训练：直接用 pilot 数据现训任务B模型（口径一致）──
async function trainModelB() {
  const { createReadStream } = await import('node:fs');
  const { createInterface } = await import('node:readline');
  const samples = [];
  const rl = createInterface({ input: createReadStream('data/selfplay_bline_pilot.jsonl'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    const oH = r.opponentsHands||[];
    if (oH.length!==2 || !r.prevPlay || r.lastPlaySeat===r.seat || r.lastPlaySeat===(r.seat+2)%4) continue;
    for (let oi=0; oi<2; oi++) {
      if (!oH[oi].length) continue;
      const info = {...r.prevPlay, size: r.prevPlay.size ?? 1};
      const y = handCanBeat(oH[oi].map(parseCardId), info, r.level)?1:0;
      samples.push({ gid:r.gameId, f: featB({...r, level: r.level}, oH[oi], oi), y });
    }
  }
  const gids=[...new Set(samples.map(s=>s.gid))].sort();
  const test=new Set(gids.filter((_,i)=>(i*7919)%1000<200));
  const train=samples.filter(s=>!test.has(s.gid));
  const DIMS=17, w=new Array(DIMS).fill(0); let b=0;
  for (let ep=0;ep<12;ep++){
    const lr=0.2/(1+ep*0.4);
    for(let i=train.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[train[i],train[j]]=[train[j],train[i]];}
    for(const s of train){let z=b;for(let d=0;d<DIMS;d++)z+=w[d]*s.f[d];const p=1/(1+Math.exp(-z));const g=p-s.y;for(let d=0;d<DIMS;d++)w[d]-=lr*g*s.f[d];b-=lr*g;}
  }
  return { w, b, dims: DIMS };
}
const fwd=(m,f)=>{let z=m.b;for(let d=0;d<m.dims;d++)z+=m.w[d]*f[d];return 1/(1+Math.exp(-z));};

function seedRng(seed){let a=(seed>>>0)||1;return()=>{a=(a+0x6D2B79F5)>>>0;let t=a;t=Math.imul(t^(t>>>15),t|1);t^=t+Math.imul(t^(t>>>7),t|61);return((t^(t>>>14))>>>0)/4294967296;};}

// 优先用已存模型（data/bline_model_b17.json，5k 全量训练）；--retrain 强制现训
// 模型选择：--mlp 用 data/bline_model_mlp.json（35维小MLP），否则 17维 LR
let model, fwdFn;
if (process.argv.includes('--mlp')) {
  model = JSON.parse(readFileSync('data/bline_model_mlp.json', 'utf8'));
  const sig = (x) => 1 / (1 + Math.exp(-x));
  fwdFn = (m, f) => {
    const z1 = m.W1.map((wj, j) => { let z = m.b1[j]; for (let d = 0; d < m.dims; d++) z += wj[d] * f[d]; return sig(z); });
    let z2 = m.b2; for (let j = 0; j < m.hidden; j++) z2 += m.W2[j] * z1[j];
    return sig(z2);
  };
  console.log(`使用 MLP 模型（${model.trainedOn}，hidden=${model.hidden}）`);
} else {
  model = JSON.parse(readFileSync('data/bline_model_b17.json', 'utf8'));
  fwdFn = (m, f) => { let z = m.b; for (let d = 0; d < m.dims; d++) z += m.w[d] * f[d]; return 1 / (1 + Math.exp(-z)); };
  console.log(`使用 LR 模型（${model.trainedOn}）`);
}

// ── 对局采样评测 ──
const st = { n:0, truthPos:0,
  belief:{c:0}, model:{c:0}, base:{c:0}, alwaysNo:{c:0} };
function judge(pred, truth, who) {
  const said = pred >= 0.5;
  if (said === truth) { st[who].c++; }
}
for (let gi=0; gi<N; gi++) {
  const seed = 7100 + gi*13;
  setRng(seedRng(seed));
  const game = createGame({ seed, level:'2', dealerSeat:0,
    players:[0,1,2,3].map(s=>({seat:s,name:'P'+s,isAI:true,tier:4})) });
  const beliefs=[0,1,2,3].map(s=>createBelief(game,s,{particles:200,seed:seed*31+s}));
  let steps=0;
  while (game.phase===PHASE.PLAYING && steps<2000) {
    const seat=game.currentSeat;
    const hand=game.hands[seat]||[];
    if (hand.length>=3) {
      const plays=enumeratePlays(hand,game.level,null);
      if (plays.length) {
        plays.sort((a,b)=>b.cards.length-a.cards.length||a.info.power-b.info.power);
        const cand=plays[0];
        const rl = rowLikeFrom(game, seat, null);
        // 采样口径同 belief_bench：候选 = 张数最多的一手（作为「上一手」喂模型）
        for (const opp of [(seat+1)%4,(seat+3)%4]) {
          if (game.finishRank[opp]) continue;
          const oppHand=game.hands[opp]||[];
          if (!oppHand.length) continue;
          const truth = handCanBeat(oppHand, cand.info, game.level);
          // 构造「对手刚打出 cand，问其他三家能否压住」的伪上一手场景
          const rowLike = { ...rl, prevPlay: {...cand.info, size: cand.cards.length}, lastPlaySeat: opp };
          const oi = opp === rl.opps[0] ? 0 : 1;
          const f = featB35(rowLike, oppHand.length, (rowLike.opponentsHands[1-oi]||[]).length);
          const pb = probOpponentCanBeat(beliefs[seat], opp, cand.cards, game.level);
          const pm = fwdFn(model, f);
          st.n++; if (truth) st.truthPos++;
          judge(pb, truth, 'belief');
          judge(pm, truth, 'model');
          // 基线在同一批样本上取多数类（流式后处理，这里先记真值）
        }
      }
    }
    // 推进对局（tier4 有 MCTS，重放一致性无影响——我们在真值上评测）
    const mv=decide(game,seat,4);
    const la={seat, action:mv.action, cards:mv.cards, info:mv.cards?identify(mv.cards,game.level):null, prevInfo: game.lastPlay?game.lastPlay.info:null};
    const res=play(game,seat,mv.cards,mv.action);
    if (res.ok) for (let s=0;s<4;s++) if (s!==seat) updateBelief(beliefs[s],game,la);
    if (!res.ok) break;
    steps++;
    if (res.finished) break;
  }
}
// 多数类基线：全猜出现更多的那一类
const posRate = st.truthPos / (st.n||1);
st.base.c = Math.round(st.n * Math.max(posRate, 1-posRate));
console.log(`\n局数 ${N}  评估点 ${st.n}  真值「能压」占比 ${(100*posRate).toFixed(1)}%`);
console.log(`手工信念（粒子滤波）  acc ${(100*st.belief.c/(st.n||1)).toFixed(1)}%`);
console.log(`学习模型（LR 17维）   acc ${(100*st.model.c/(st.n||1)).toFixed(1)}%`);
console.log(`多数类基线            acc ${(100*st.base.c/(st.n||1)).toFixed(1)}%`);
console.log(`学习 vs 信念  ${( (st.model.c-st.belief.c)/(st.n||1)*100>=0?'+':'' )}${((st.model.c-st.belief.c)/(st.n||1)*100).toFixed(1)} 点`);
console.log(`学习 vs 基线  ${( (st.model.c-st.base.c)/(st.n||1)*100>=0?'+':'' )}${((st.model.c-st.base.c)/(st.n||1)*100).toFixed(1)} 点`);
console.log(`信念 vs 基线  ${( (st.belief.c-st.base.c)/(st.n||1)*100>=0?'+':'' )}${((st.belief.c-st.base.c)/(st.n||1)*100).toFixed(1)} 点`);
