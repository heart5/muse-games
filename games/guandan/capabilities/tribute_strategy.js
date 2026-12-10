// 能力积木 · 贡还策略（还贡三原则 / 双模式）
//
// ── 为什么独立成模块 ────────────────────────────────────────────────
// 贡还环节有两种性质完全不同的逻辑，此前混在 tribute.js 里：
//   1. 客观规则（强制选牌、校验、状态推进、兜底）——公共设施，留在 tribute.js；
//   2. 主观策略（还贡三原则/双模式）——**能力积木**，本模块。
//
// 策略是 v1/v2 共享的可选能力：v2 生产默认开启、v1 经 GD_V1_TRIBUTE=1 开启，
// tools/tribute_ab.mjs 直接调用做 A/B。它不是某个引擎的私有资产，
// 因此独立为能力模块、按需插拔，而不是搬进某一个引擎或复制两份（那是冗余，反积木）。
//
// 依赖方向（单向，无环）：
//   rules.js ← tribute_strategy.js（本模块）← tribute.js（re-export 兼容）← 引擎/工具
//
// 本文件内容从 tribute.js:133-188 逐字迁出（仅 import 路径调整），零行为变化。
// 牌力口径只用 rules.js 的 naturalValue / RANKS，不内联牌力字面量（铁律 12）。
import { naturalValue, RANKS } from '../rules.js';

const NV = (c) => naturalValue(c); // 2→2 ... A→14，小王 20 大王 21

// ── 策略专用 helper（原 tribute.js:24-31，只被策略使用）────────────
const isJoker = (c) => !!c.isJoker;
const isLevel = (c, level) => !c.isJoker && String(c.rank) === String(level);
// 顺子命门：3/4/5（排除王与级牌）
const isLadder = (c, level) => !c.isJoker && String(c.rank) !== String(level)
  && NV(c) >= 3 && NV(c) <= 5;

function suitRich(hand, c) {
  return hand.filter((x) => x.suit === c.suit && !x.isJoker).length >= 3;
}

function rankCount(hand, c, level) {
  return hand.filter((x) => x.rank === c.rank && !x.isJoker && !isLevel(x, level)).length;
}

/** 还贡选牌。toSeat 是受牌方座位，同队→投桃报李，对手→拆桥断后。 */
export function chooseReturn(game, seat, toSeat) {
  const hand = game.hands[seat] || [];
  const level = game.level;
  const isPartner = (seat + toSeat) % 2 === 0; // 0/2 或 1/3 同队
  const pool = hand.filter((c) => !isJoker(c) && !isLevel(c, level) && NV(c) <= 10);
  const fallback = hand
    .filter((c) => !isJoker(c) && !isLevel(c, level))
    .sort((a, b) => NV(a) - NV(b))[0]
    || hand.slice().sort((a, b) => NV(a) - NV(b))[0];
  const final = pool.length ? pool : (fallback ? [fallback] : []);
  if (!final.length) return null;

  const scored = final.map((c) => {
    const n = rankCount(hand, c, level);
    const v = RANKS.indexOf(String(c.rank));
    let score;
    if (isPartner) {
      // 投桃报李：还小 → 命门 5/7/10 → 富余散单
      score = -NV(c);
      if (isLadder(c, level)) score += 6;
      if (v === 3 || v === 5 || v === 8) score += 4; // 5 / 7 / 10
      if (n >= 2) score -= 5;                        // 不拆自己结构
      if (n === 1 && suitRich(hand, c)) score += 2;
    } else {
      // 拆桥断后：中位偏大 8/9，绝不送命门、不拆结构
      score = NV(c);
      if (isLadder(c, level)) score -= 8;
      if (v === 6 || v === 7) score += 4;            // 8 / 9
      if (v === 8 || v === 9) score += 2;            // 10 / J
      if (n >= 2) score -= 6;                        // 拆三不拆对
      if (n === 1 && suitRich(hand, c)) score += 1;
    }
    return { card: c, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const pick = scored[0];
  const isFallback = !pool.length;
  const reason = isFallback
    ? '兜底：整手无 ≤10 牌，还最小非级牌'
    : (isPartner
      ? (isLadder(pick.card, level) ? '投桃报李：还顺子命门帮队友成顺' : '投桃报李：还小牌/富余散单')
      : '拆桥断后：还中位偏大、不送命门不拆结构');
  return { card: pick.card, reason };
}

/** 策略入口：进贡无选择权（返回 null），只有还贡走知识层。 */
export function chooseTributeAction(game, seat) {
  const t = game.tributeTask;
  if (!t || t.from !== seat) return null;
  if (t.kind === 'tribute') return null; // 进贡由 game.js 强制取最大牌
  return chooseReturn(game, seat, t.to);
}
