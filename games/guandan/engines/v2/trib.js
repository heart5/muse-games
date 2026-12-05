// v2「谋定 Tactician」贡还策略层（P1 核心增量）。
//
// 规则修正（2026-12-03，用户指正）：掼蛋进贡**没有选择权**——进贡方必须交手里
// 最大的牌（红桃级牌除外），由 game.js 强制取牌。因此本模块只负责**还贡**策略。
// （此前曾按「贡牌可自选」设计三原则，前提错误，已删。）
//
// 还贡策略（唯一有选择权的环节）：
//   还队友：还小不还大 → 顺子命门 5/7/10 优先 → 自己富余散单顺手送；
//   还对手：还中位偏大（8/9 最优，10/J 次优）拆对手小牌潜力，
//           绝不送 3/4/5 命门、不拆对子三张（拆三不拆对）。
//
// 全部纯函数；返回 { card, reason } 便于复盘与轨迹记录。
import { naturalValue, RANKS } from '../../rules.js';

const NV = (c) => naturalValue(c); // 2→2 ... A→14，小王 20 大王 21

const isJoker = (c) => !!c.isJoker;
const isLevel = (c, level) => !c.isJoker && String(c.rank) === String(level);
// 顺子命门：攻略点名的 3/4/5（排除王与级牌）
const isLadder = (c, level) => !c.isJoker && String(c.rank) !== String(level)
  && NV(c) >= 3 && NV(c) <= 5;
// 连顺窗口（3..J）边界关键度：3 端与 J 端缺了即断
function ladderEdge(rank) {
  const v = RANKS.indexOf(String(rank));
  if (v < 1 || v > 9) return 0; // 3..J 之外（含 2/Q/K/A）
  return v <= 2 ? 2 : (v >= 8 ? 1 : 0);
}

// 该点数张数的结构值：4+=炸弹骨架，3=三张，2=对子，1=散单
function structureValue(n) {
  if (n >= 4) return 4;
  if (n === 3) return 3;
  if (n === 2) return 2;
  return 0;
}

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
  // 合规池：≤10、非王、非级牌（统一口径 2026-12-03，国家体育总局竞赛规则）
  const pool = hand.filter((c) => !isJoker(c) && !isLevel(c, level) && NV(c) <= 10);
  // 兜底：整手无 ≤10 牌（规则未规定，实测几乎不可能）。取最小自然值非王牌，
  // 保证「选出的牌一定合法」，而不是随便挑一张可能导致提交失败。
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

/** 统一入口：进贡无选择权（强制最大牌），只有还贡走知识层。 */
export function chooseTributeAction(game, seat) {
  const t = game.tributeTask;
  if (!t) return null;
  if (t.kind === 'tribute') return null; // 进贡由 game.js 强制取最大牌，引擎无决策空间
  return chooseReturn(game, seat, t.to);
}
