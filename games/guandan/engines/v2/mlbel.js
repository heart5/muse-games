// v2 第五知识层「ML 信念」：用 B 线训练的对手手牌预测 MLP（35维）辅助跟牌决策。
//
// 接入哲学（与 COMPO 教训相反）：不接管候选排序，只做一个决策维度的修正——
// A) tier2 决定跟牌，但 ML 判定「两家对手压不住概率都很低」且 tier2 选的是
//    大牌（浪费）→ 降级为同型最小跟牌（省大牌）。
// B) tier2 决定 pass，但 ML 判定「两家对手都压不住」→ 升级为便宜跟牌（抢权）。
// 实测分布（§25 续 9）：pass 场景 ML「安全」只 7.8%（B 罕见），跟牌场景是主战场。
// 离线证据（§25 续 6~8）：MLP24 离线 84.8% / 在线 79.9%，vs 信念 +10.8。

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import { featB35, powerOf } from './featB35.js';
import { enumeratePlays } from '../../foundation/enumeration.js';
import { canBeat } from '../../identify.js';

let MODEL = null;
function loadModel() {
  if (MODEL !== null) return MODEL;
  const p = join(dirname(fileURLToPath(import.meta.url)), '../../../../data/bline_model_mlp.json');   // v2/→engines→guandan→games→根
  try {
    if (!existsSync(p)) { MODEL = false; return MODEL; }
    MODEL = JSON.parse(readFileSync(p, 'utf8'));
  } catch { MODEL = false; }
  return MODEL;
}
const sig = (x) => 1 / (1 + Math.exp(-x));
function predict(r, oppLen, otherOppLen) {
  const m = loadModel();
  if (!m) return null;
  const f = featB35(r, oppLen, otherOppLen);
  const z1 = m.W1.map((wj, j) => { let z = m.b1[j]; for (let d = 0; d < m.dims; d++) z += wj[d] * f[d]; return sig(z); });
  let z2 = m.b2; for (let j = 0; j < m.hidden; j++) z2 += m.W2[j] * z1[j];
  return sig(z2);
}

// 从 game 构造 rowLike（与训练口径一致的可见信息）
export function rowLikeFrom(game, seat) {
  const partner = (seat + 2) % 4;
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const played = [];
  for (const h of game.history || []) if (h.action === 'play' && h.cards) for (const c of h.cards) played.push(c.id);
  return {
    seat, level: game.level,
    hand: (game.hands[seat] || []).map(c => c.id),
    prevPlay: game.lastPlay ? { ...game.lastPlay.info } : null,
    lastPlaySeat: game.lastPlaySeat,
    played,
    partnerHand: (game.hands[partner] || []).map(c => c.id),
    opponentsHands: opps.map(s => (game.hands[s] || []).map(c => c.id)),
    opps,
  };
}

/**
 * 跟牌辅助判定。返回 null（不干预）或 { action:'play', cards, reason }。
 * A) 跟牌省大牌：tier2 想跟 bestCards，ML 两家压不住概率 < P_MIN 时，
 *    若存在更便宜的同型跟牌则替换（不动炸弹、不走完的牌）。
 * B) pass 抢权：tier2 pass 且 ML 两家压不住概率 < P_MIN_STRONG，改便宜跟牌。
 */
export function mlFollow(game, seat, tier, t2 = null) {
  if (process.env.GD_V2_MLBEL !== '1') return null;
  const m = loadModel();
  if (!m) return null;
  const P_MIN = Number(process.env.GD_V2_MLBEL_PMIN || 0.3);

  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  const prevSeat = game.lastPlaySeat;
  if (!prevInfo || !prevSeat || prevSeat === (seat + 2) % 4 || prevSeat === seat) return null;
  const hand = game.hands[seat] || [];
  if (!hand.length || hand.length <= 8) return null;   // 残局归 endgame/精确求解管

  let opts;
  try { opts = enumeratePlays(hand, game.level, prevInfo); } catch { return null; }
  const isBombT = (t) => ['bomb', 'four_kings', 'straight_flush'].includes(t);
  const sumPow = (cs) => cs.reduce((a, c) => a + powerOf(c.rank, game.level), 0);

  // ML：两家对手「压不住当前牌型」的概率（模型输出的是「压得住」概率）
  const rl = rowLikeFrom(game, seat);
  const oppLens = rl.opps.map(s => (game.hands[s] || []).length);
  const s0 = 1 - predict(rl, oppLens[0], oppLens[1]);
  const s1 = 1 - predict(rl, oppLens[1], oppLens[0]);
  const safeMin = Math.min(s0, s1);

  const beatable = (opts || []).filter(o => canBeat(o.info, prevInfo) && !isBombT(o.info.type));
  if (!beatable.length) return null;
  const cheapest = beatable.slice().sort((a, b) => sumPow(a.cards) - sumPow(b.cards))[0];

  // B) pass 抢权（少见但干净）
  if (t2 === 'pass') {
    if (safeMin >= P_MIN) return null;
    return { action: 'play', cards: cheapest.cards, reason: `ML跟牌抢权(安全${safeMin.toFixed(2)})` };
  }

  // A) 跟牌省大牌：tier2 选的跟牌明显贵、而 ML 说对手大概率压不住
  if (t2 && t2.cards) {
    const best = t2.cards;
    if (safeMin >= P_MIN) return null;              // 对手可能压得住：不干预（跟大牌有必要性）
    const cheapPow = sumPow(cheapest.cards), bestPow = sumPow(best);
    if (bestPow - cheapPow >= 6) {                  // 至少省 6 点牌力才值得改
      return { action: 'play', cards: cheapest.cards, reason: `ML省大牌(安全${safeMin.toFixed(2)},省${bestPow - cheapPow}点)` };
    }
  }
  return null;
}
