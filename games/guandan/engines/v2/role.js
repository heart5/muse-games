// v2 P2 角色分工层（role）。
//
// 设计依据（2026-12-03 离线验证，tools/v2_signal_check.mjs 300 局）：
//   - 开局牌面火力差与胜负强负相关（r=-0.201）：火力强的队反而输更多 →
//     「火力强=主攻」被数据否决，角色不能按开局牌面定。
//   - 开局手数差/死牌差零信息（r≈0.03/0.0）→ 组牌/角色依据改为盘中可观测态势。
//
// 角色判定（盘中动态，每手刷新）：
//   - 谁的 estimateHands 更少（走牌更快）→ 谁是主攻；队友自动为助攻。
//   - 残局（我 ≤10 张）永远是主攻（要冲刺）。
//   - 态势相近 → 双主（各自冲刺），队友压力态 → 我主攻让队友走。
//
// 行为差异（助攻→主攻让权，P2 只做两条最稳的）：
//   R1 助攻跟牌不压队友：队友领出且管得上时 → 过（谁打谁收）。
//      例外：队友领的是小单张且我≤6张（冲刺收尾）→ 压。
//   R2 主攻领出后队友读势：主攻小单张试探 → 助攻用大牌封顶防对手 cheap 跟
//      （2026-12-03 检索：下家出牌对家过 → 大牌封堵防谁打谁收）。
//      P2 先不做 R2（依赖对手意图推断，易过拟合），只做 R1 + 角色日志。
import { estimateHands } from '../../foundation/enumeration.js';
import { partnerOf } from './situ.js';

/**
 * 判定角色。
 * @returns {{role:'attacker'|'supporter'|'dual', reason:string}}
 */
export function judgeRole(game, seat) {
  const hand = game.hands[seat] || [];
  const partner = partnerOf(seat);
  const partnerHand = game.hands[partner] || [];

  if (hand.length <= 10) return { role: 'attacker', reason: '残局冲刺（≤10 张）' };

  const myHands = estimateHands(hand, game.level);
  const partnerHands = estimateHands(partnerHand, game.level);
  if (myHands + 2 <= partnerHands) return { role: 'attacker', reason: `我手数 ${myHands} ≪ 队友 ${partnerHands}，我主攻` };
  if (partnerHands + 2 <= myHands) return { role: 'supporter', reason: `队友手数 ${partnerHands} ≪ 我 ${myHands}，我助攻` };
  return { role: 'dual', reason: `手数相近（${myHands} vs ${partnerHands}），双主` };
}

/**
 * R1：助攻跟牌让权判断。
 * @param {object} game
 * @param {number} seat
 * @param {object} role judgeRole 结果
 * @param {object} prevInfo 队友领出的牌型信息（game.lastPlay.info）
 * @returns {boolean} true = 建议过牌（不压队友）
 */
export function shouldPassToPartner(game, seat, role, prevInfo) {
  if (role.role !== 'supporter') return false;
  if (!prevInfo) return false;
  const leaderSeat = game.lastPlaySeat;
  if (leaderSeat !== partnerOf(seat)) return false; // 只对队友领出让权

  // 冲刺例外：我 ≤6 张，收尾优先，该压就压
  if ((game.hands[seat] || []).length <= 6) return false;

  // R1narrow（2026-12-04 实验开关 GD_V2_ROLE_NARROW=1）：
  //   原版对重牌型（顺子/三带二）也一律过 → 疑似负收益来源。
  //   收窄：只有队友领单张/对子才让权；重牌型不过，交回正常候选逻辑。
  if (process.env.GD_V2_ROLE_NARROW === '1') {
    return ['single', 'pair'].includes(prevInfo.type);
  }

  // 队友领的是单张/对子等轻牌型 → 让权（谁打谁收）
  if (['single', 'pair'].includes(prevInfo.type)) return true;

  // 队友领重牌型（顺子/三带二等）→ 助攻通常也该过（队友在清结构）
  return true;
}
