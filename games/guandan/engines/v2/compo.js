// v2 P2 组牌规划层（compo）。
//
// 职责：领出时的知识改选——tier2 候选之上，按「组牌心法」重排优先级：
//   C1 先出死牌：单张孤牌（成对/成顺都无望的点数）趁领出权尽早甩，手里少一手是一手；
//   C2 情况不明，对子先行：开局信息少时优先出小对子（试探 + 不浪费大牌力）；
//   C3 大牌力后置：开局不领大牌/炸弹/王，留控制力（与 C1/C2 联合打分）；
//   C4 留火余地：不顺子胚子/同花胚子的点数优先保留（打分惩罚消耗它们的候选）。
//
// 只改「领出选择」，跟牌不干预（跟牌归 role 层与 tier2 原逻辑）。
// 全部纯函数；输入候选列表 { cards, info }[]，输出打分后的首选。
import { isWild, naturalValue } from '../../rules.js';

const RANK_SEQ = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];

// P3 逐条消融开关（默认全开；GD_V2_C1=0 等可单独关闭某条心法）。
// A2 跟改：C1~C4 改为 scoreLeads() 决策内逐次读 process.env（原模块级 C_RULES
// const 会在 import 时定型，导致同进程切 env 无效——见 §11.1(c) / H6）。
// 逐决策读仅 4 次布尔判断，开销可忽略；A/B 统一 mirror-seed 同进程碰撞。

function rankCount(hand, rank, level) {
  return hand.filter((c) => !c.isJoker && !isWild(c, level) && String(c.rank) === String(rank)).length;
}

// 点数 c 是否「顺子活牌」：存在一个 5 连窗口，除它之外缺口 ≤1（可用万能牌补）
function ladderAlive(hand, c, level) {
  const present = new Set(hand.filter((x) => !x.isJoker && !isWild(x, level)).map((x) => String(x.rank)));
  const wilds = hand.filter((x) => isWild(x, level)).length;
  const v = RANK_SEQ.indexOf(String(c.rank));
  if (v < 0) return false;
  for (let lo = Math.max(0, v - 4); lo <= Math.min(8, v); lo++) {
    let miss = 0;
    for (let i = lo; i < lo + 5; i++) {
      if (i !== v && !present.has(RANK_SEQ[i])) miss++;
    }
    if (miss - wilds <= 1) return true; // 缺口可用万 能牌或下一张补上 → 活
  }
  return false;
}

/** 领出候选打分。返回新数组（含 score），不修改入参。 */
export function scoreLeads(game, seat, plays) {
  // 每条心法的开关在**本次领出决策**内读取，确保同进程切 env 后立即生效。
  const rules = {
    C1: process.env.GD_V2_C1 !== '0', // 先出死牌
    C2: process.env.GD_V2_C2 !== '0', // 情况不明对子先行
    C3: process.env.GD_V2_C3 !== '0', // 大牌力后置
    C4: process.env.GD_V2_C4 !== '0', // 留火余地
  };
  const hand = game.hands[seat] || [];
  const level = game.level;
  const handCount = hand.length;
  const historyPlays = (game.history || []).filter((h) => h.action === 'play').length;
  const opening = historyPlays < 8; // 开局信息少

  return plays.map((p) => {
    const info = p.info;
    const n = p.cards.length;
    let score = 0;

    // C3 大牌力后置：power 越高越不该现在领（炸弹/王几乎禁领）
    if (rules.C3) {
      score -= info.power * 0.02;
      if (info.type === 'bomb' || info.type === 'four_kings') score -= 8;
    }

    if (info.type === 'single') {
      const c = p.cards[0];
      const cnt = rankCount(hand, c.rank, level);
      // C1 先出死牌：单张 + 不成对(=1) + 顺子窗口死 → 高分奖励；顺子活牌/成对潜力不急着甩
      if (rules.C1 && cnt === 1 && !ladderAlive(hand, c, level)) score += 5;
      else if (rules.C1 && cnt === 1) score += 1.5;          // 单张但不死：中性偏出（试探）
      // 级牌/2/王不外送
      if (c.isJoker || String(c.rank) === String(level) || naturalValue(c) >= 15) score -= 6;
    }

    if (info.type === 'pair') {
      // C2 情况不明对子先行：开局小对子加分
      const top = Math.max(...p.cards.map((c) => naturalValue(c)));
      if (rules.C2 && opening) score += 2.5;
      if (rules.C2 && top <= 8) score += 1;                  // 小对优先
      // 别拆潜在三张/炸：该点数在手 ≥3 张时惩罚
      const rk = p.cards[0].rank;
      if (rankCount(hand, rk, level) >= 3) score -= 4;
    }

    if (info.type === 'straight' || info.type === 'consecutive_pairs') {
      // 顺子是走牌主力：中前局积极出，且优先用掉将死的窗口
      score += 1.5;
      // C4 留火余地惩罚：候选消耗了同花胚子花色的 3 张以上 → 减分（粗判）
      const suitCnt = new Map();
      for (const c of p.cards) if (!c.isJoker && !isWild(c, level)) suitCnt.set(c.suit, (suitCnt.get(c.suit) || 0) + 1);
      if (rules.C4) for (const [, k] of suitCnt) if (k >= 3) score -= 1.5;
    }

    // 少出多赢：一次出掉的张数越多越好（宽牌型优先）
    score += n * 0.15;

    // 残局倾向：手里牌少时不再讲究，能出就出（越接近走完越激进）
    if (handCount <= 10) score += n * 0.1;

    return { ...p, score };
  }).sort((a, b) => b.score - a.score);
}

/** 领出首选；plays 为空返回 null。 */
export function pickLead(game, seat, plays) {
  if (!plays || !plays.length) return null;
  return scoreLeads(game, seat, plays)[0];
}
