// v2「谋定 Tactician」态势层：把局面读成结构化态势。
//
// P1 只做确定性读数（不猜牌、不用 belief）：阶段、手数差、报牌、贡还窗口。
// 后续 P2 在此扩展对手画像（接 belief.js），P3 扩展炸弹时机。
// 全部纯函数：输入 game/seat，输出新对象，不改 game。
import { estimateHands } from '../../foundation/enumeration.js';
import { naturalValue } from '../../rules.js';

// 队伍约定：0/2 一队，1/3 一队（与 computeResult 一致）
export const TEAM_A = [0, 2];
export const TEAM_B = [1, 3];

export function teamOf(seat) { return seat % 2 === 0 ? TEAM_A : TEAM_B; }
export function partnerOf(seat) { return (seat + 2) % 4; }

/**
 * 读取局面态势。
 * @param {object} game
 * @param {number} seat 决策座位
 * @returns {object} situ
 */
export function readSitu(game, seat) {
  const level = game.level;
  const hand = game.hands[seat] || [];
  const partner = partnerOf(seat);
  const partnerHand = game.hands[partner] || [];
  const oppSeats = teamOf(seat) === TEAM_A ? TEAM_B : TEAM_A;
  const oppHands = oppSeats.map((s) => game.hands[s] || []);

  const myHands = estimateHands(hand, level);
  const partnerHands = estimateHands(partnerHand, level);
  const oppHandsEst = oppHands.map((h) => estimateHands(h, level));
  const teamHands = myHands + partnerHands;
  const oppHandsTotal = oppHandsEst[0] + oppHandsEst[1];
  const handsDiff = oppHandsTotal - teamHands; // 正 = 我队整体更顺

  // 全场最少剩牌（含队友）：残局判定与「卡轮」判断都用它
  const allCounts = [hand.length, partnerHand.length, ...oppHands.map((h) => h.length)];
  const minAll = Math.min(...allCounts);
  const minOpp = Math.min(...oppHands.map((h) => h.length));

  // 阶段：残局（有人 ≤8）> 中局（自己打过 8 手）> 开局
  // history 含进贡记录，出牌动作用 action==='play' 过滤
  const plays = (game.history || []).filter((h) => h.action === 'play').length;
  let phase = 'opening';
  if (minAll <= 8) phase = 'endgame';
  else if (plays >= 8) phase = 'midgame';

  // 报牌：出牌阶段各家 ≤10 张须报数（规则），这里直接读手牌数
  const reported = {
    partner: partnerHand.length,
    opponents: oppHands.map((h) => h.length),
  };

  // 我是否双下位（上局双下 → 本局要进贡）：仅进贡阶段有贡还窗口
  const t = game.tributeTask || null;
  const tributeWindow = t && t.from === seat
    ? { kind: t.kind, to: t.to, given: t.given || null, pairs: t.pairs || [] }
    : null;

  // 队伍是否双下（本局结束后的升级预期，供 P2/P3 用）
  const finished = game.finishRank || {};
  const teamDone = teamOf(seat).map((s) => finished[s] || null);

  return {
    seat, partner, level,
    hand, handCount: hand.length,
    partnerCount: partnerHand.length,
    oppCounts: oppHands.map((h) => h.length),
    myHands, partnerHands, oppHandsEst, handsDiff,
    minAll, minOpp,
    phase, plays,
    isLead: !game.lastPlay,
    reported,
    tributeWindow,
    teamDone,
  };
}
