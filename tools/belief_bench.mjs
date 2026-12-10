// 信念推断 bench：
//   1) 预测准确率：「belief 预测对手能否压住我的手牌」vs「实际对手手里是否压得住」
//   2) 单步 update 耗时
//   3) 与「不更新（初始均匀）」的基线对比 —— 这是判断信念是否真的学到了东西的唯一方法
// 用法: node tools/belief_bench.mjs [局数]
//
// 关键：真值用「对手真实手牌 + 真实 canBeat」算，绝不用信念自己的估计当真值。
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { createBelief, updateBelief, probOpponentCanBeat, likelyHasBomb } from '../games/guandan/foundation/belief.js';
import { identify, canBeat } from '../games/guandan/identify.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';

for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;

function seedRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 真值：该家真实手牌里是否存在一手能压住 info 的牌
// 注意 enumeratePlays(hand, level, prevInfo) 的第三参数只是「过滤提示」，
// 直接传 null 时返回的是全部可出牌型（含不能压的）。必须自己用 canBeat 判。
function reallyCanBeat(hand, info, level) {
  if (!hand || hand.length === 0) return false;
  const opts = enumeratePlays(hand, level, info);
  return opts.some((o) => canBeat(o.info, info));
}

// 判断某家「理论上能否压住 info」——纯看手牌，与信念无关
function handCanBeat(hand, info, level) {
  if (!hand || !hand.length) return false;
  return enumeratePlays(hand, level, info).some((o) => canBeat(o.info, info));
}

function reallyHasBomb(hand) {
  const m = new Map();
  for (const c of hand) {
    if (c.isJoker) continue;
    m.set(c.rank, (m.get(c.rank) || 0) + 1);
  }
  for (const v of m.values()) if (v >= 4) return true;
  const kings = hand.filter((c) => c.isJoker).length;
  return kings >= 4;
}

const N = Number(process.argv[2] || 100);

// 统计容器：预测 vs 真值
const stat = {
  samples: 0,          // 对手真能压
  hit: 0,              // 预测「能压」且真能压
  miss: 0,             // 预测「能压」但真压不住
  correctNo: 0,        // 预测「不能压」且真压不住
  falseNo: 0,          // 预测「不能压」但真能压
  baseCorrect: 0,      // 均匀基线（0.5 → 永远猜「不能压」）的正确数
  truthPos: 0,         // 真值「能压」的样本数
  updateMs: [],        // 单步耗时
  games: 0,
  errs: 0,
};

const BOMB_STAT = { n: 0, correct: 0 };

// JIT 预热：首次调用 updateBelief 要走优化器编译，会跑出 19ms 的离群值，
// 把它计入「单步耗时」会误报超标。这里先空跑让它编译完。
// 用独立的一次性 belief（每次重建），避免把预热消耗写进正式统计。
{
  const warmGame = createGame({ seed: 778, level: '2', dealerSeat: 0,
    players: [0, 1, 2, 3].map((x) => ({ seat: x, name: 'W' + x, isAI: true, tier: 4 })) });
  for (let k = 0; k < 1500; k++) {
    const b = createBelief(warmGame, 0, { particles: 200, seed: 9000 + k });
    updateBelief(b, warmGame, { seat: 1, action: 'pass', prevInfo: { type: 'single', power: 5 } });
    updateBelief(b, warmGame, { seat: 2, action: 'pass', prevInfo: { type: 'pair', power: 8 } });
  }
}

for (let gi = 0; gi < N; gi++) {
  const seed = 7100 + gi * 13;
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: 4 }));
  setRng(seedRng(seed));
  let game;
  try { game = createGame({ seed, level: '2', dealerSeat: 0, players }); }
  catch (e) { stat.errs++; continue; }

  const beliefs = [0, 1, 2, 3].map((s) => createBelief(game, s, { particles: 200, seed: seed * 31 + s }));
  let steps = 0;
  let ok = true;

  while (game.phase === PHASE.PLAYING && steps < 2000) {
    const seat = game.currentSeat;
    const hand = game.hands[seat] || [];
    const prevInfo = game.lastPlay ? game.lastPlay.info : null;
    const belief = beliefs[seat];

    // ── 采样评估点：每个决策前，抽一个「潜在的领出牌」问信念能不能被单个对手压住
    //    只在手里还有牌、且局面不太靠后时采样，避免残局样本全是「能压」
    if (hand.length >= 3) {
      const plays = enumeratePlays(hand, game.level, null);
      if (plays.length) {
        // 取张数最多的一手（最像领出选择）
        plays.sort((a, b) => b.cards.length - a.cards.length || a.info.power - b.info.power);
        const cand = plays[0];
        for (const opp of [(seat + 1) % 4, (seat + 3) % 4]) {
          if (game.finishRank[opp]) continue;
          const oppHand = game.hands[opp] || [];
          if (!oppHand.length) continue;
          const pred = probOpponentCanBeat(belief, opp, cand.cards, game.level);
          // 真值必须用真实手牌判定，不能拿信念自己的估计当真值
          const truth = handCanBeat(oppHand, cand.info, game.level);
          const said = pred >= 0.5;
          stat.samples++;
          stat.truthPos += truth ? 1 : 0;
          if (said && truth) stat.hit++;
          else if (said && !truth) stat.miss++;
          else if (!said && !truth) { stat.correctNo++; stat.baseCorrect++; }
          else stat.falseNo++;
        }
      }

      // 炸弹预测
      for (const opp of [(seat + 1) % 4, (seat + 3) % 4]) {
        if (game.finishRank[opp]) continue;
        const oppHand = game.hands[opp] || [];
        if (!oppHand.length) continue;
        const pb = likelyHasBomb(belief, opp);
        const tb = reallyHasBomb(oppHand);
        BOMB_STAT.n++;
        if ((pb >= 0.5) === tb) BOMB_STAT.correct++;
      }
    }

    let mv;
    try { mv = decide(game, seat, 4); }
    catch (e) { stat.errs++; ok = false; break; }

    // 记录决策后更新耗时
    const la = {
      seat,
      action: mv.action,
      cards: mv.cards,
      info: mv.cards ? identify(mv.cards, game.level) : null,
      prevInfo,
    };
    const before = { ...mv };
    const res = play(game, seat, mv.cards, mv.action);

    if (res.ok) {
      // 在这手真正打出后，用同一个观测更新所有家的信念（每家视角不同）
      for (let s = 0; s < 4; s++) {
        if (s === seat) continue;
        const t0 = process.hrtime.bigint();
        updateBelief(beliefs[s], game, la);
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        if (stat.updateMs.length < 20000) stat.updateMs.push(ms);
      }
    } else {
      stat.errs++;
      ok = false;
      break;
    }
    steps++;
    if (res.finished) break;
  }
  if (ok) stat.games++;
}

const totalPred = stat.samples;
const correct = stat.hit + stat.correctNo;
const acc = totalPred ? correct / totalPred : 0;
// 基线取「多数类」：正样本 <50% 时全猜「不能压」，否则全猜「能压」。
// 这比固定猜「不能压」更公平——否则 50% 临界点的样本会被白送。
const posRate0 = totalPred ? stat.truthPos / totalPred : 0;
const baseAcc = posRate0 >= 0.5 ? posRate0 : (1 - posRate0);
const posRate = totalPred ? stat.truthPos / totalPred : 0;

stat.updateMs.sort((a, b) => a - b);
const ms = stat.updateMs;
const pct = (q) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(ms.length * q))] : 0);

console.log(`局数 ${stat.games}/${N}   评估点 ${totalPred}   err=${stat.errs}`);
console.log(`真值「能压」占比 ${(posRate * 100).toFixed(1)}%  （正样本越少，全猜「不能压」越占便宜）`);
console.log('');
console.log(`信念准确率      ${(acc * 100).toFixed(1)}%   目标 ≥65%`);
console.log(`多数类基线准确率 ${(baseAcc * 100).toFixed(1)}%  （全猜出现更多的那一类）`);
console.log(`信念 vs 基线    ${((acc - baseAcc) * 100 >= 0 ? '+' : '')}${((acc - baseAcc) * 100).toFixed(1)} 点`);
console.log('');
console.log(`  预测能压且真能压 ${stat.hit}`);
console.log(`  预测能压但压不住 ${stat.miss}`);
console.log(`  预测不能压且真不能 ${stat.correctNo}`);
console.log(`  预测不能压但真能   ${stat.falseNo}`);
console.log('');
console.log(`炸弹预测准确率  ${BOMB_STAT.n ? ((BOMB_STAT.correct / BOMB_STAT.n) * 100).toFixed(1) : 'n/a'}%  (${BOMB_STAT.n} 点)`);
console.log(`update 耗时     avg ${(ms.reduce((a, b) => a + b, 0) / (ms.length || 1)).toFixed(3)}ms  p50 ${pct(0.5).toFixed(3)}  p95 ${pct(0.95).toFixed(3)}  max ${(ms[ms.length - 1] || 0).toFixed(3)}ms  目标 <5ms`);
