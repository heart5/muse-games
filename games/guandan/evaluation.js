// 掼蛋牌力评价：L0 共享服务层唯一出口（四层架构 §29 / L0-a）
//
// 本文件是牌力数值的唯一权威定义。四种历史量纲全部在此集中定义：
//   · power        — 出牌评分量纲：王 17/16、万能牌 15.5、级牌 15、其余顺位+2
//   · powerOf      — 旧别名（rank 字符串入口，兼容 featB35，缺 15.5 档）
//   · cardValue    — 比较大小量纲：王 1000/900、级牌 800、其余顺位+2
//   · naturalValue — 顺子自然序量纲：2–14（王 0）
// 只依赖 rules.js 的 isWild / RANKS；不 import ai.js / belief.js，避免循环依赖。
// 纯转调：数值与原四份实现逐字一致，零行为变化。
// 依赖方向：evaluation → rules(isWild/RANKS)；rules.cardValue/naturalValue
// 反向转调本出口。ESM 循环在调用期解析，模块初始化期不触碰绑定，安全。

import { isWild, RANKS } from './rules.js';

// ── 出牌评分量纲（ai.js / belief.js 的 power 口径）────────────
export function power(card, level) {
  if (card.isJoker) return card.isBig ? 17 : 16;
  if (isWild(card, level)) return 15.5;          // 万能牌极珍贵
  if (card.rank === level) return 15;            // 级牌
  return RANKS.indexOf(card.rank) + 2;
}

// 旧别名：rank 字符串入口（featB35 的 powerOf 口径，缺 15.5 档）
// 保持旧量纲兼容——只接收 rank 字符串，无法区分红桃级牌，故无 15.5 档。
export function powerOf(rank, level) {
  if (rank === '大') return 17;
  if (rank === '小') return 16;
  if (rank === level) return 15;
  return RANKS.indexOf(rank) + 2;
}

// ── 比较大小量纲（rules.cardValue 口径）───────────────────────
// 级牌在 identify.info.power 中的固定值（回放分析工具据此反推级牌）
export const LEVEL_CARD_VALUE = 800;

export function cardValue(card, level) {
  if (card.isJoker) return card.isBig ? 1000 : 900;
  if (card.rank === level) return LEVEL_CARD_VALUE; // 级牌
  return RANKS.indexOf(card.rank) + 2; // 2 -> 2, A -> 14
}

// ── 顺子自然序量纲（rules.naturalValue 口径）──────────────────
export function naturalValue(card) {
  if (card.isJoker) return 0;
  return RANKS.indexOf(card.rank) + 2;
}
