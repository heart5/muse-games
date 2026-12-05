// v2 价值网推理：线性模型（z = w·x + b），特征由 replay_features 现算。
//
// 与 v1 value_net.js 的区别：
//   · 特征 34 维（含 estimateHands 手数、控场牌、跟牌成本），v1 只有 21 维粗特征
//   · 标签来自 100 次重放平均（去噪），不是单局结果
//   · 训练好的权重在「原始特征」坐标系，推理无需标准化参数
//
// 叶子推理预算：MCTS 每个叶子都要调一次，必须便宜。
//   VN_LEAD_BUDGET/FOLLOW_BUDGET（默认 12）：手牌超过时跳过重枚举特征。

import { readFileSync } from 'node:fs';
import { seatFeatures } from '../../tools/vnet/replay_features.mjs';

export const FEATURE_NAMES_V2 = null; // 见 model.featureNames

/**
 * 加载模型。文件缺失/版本不符时返回 null（优雅降级到短 rollout + 原 payoff）。
 */
export function loadValueModel2(path) {
  try {
    const model = JSON.parse(readFileSync(path, 'utf8'));
    if (!Array.isArray(model.weights) || model.version !== 2) return null;
    return model;
  } catch {
    return null;
  }
}

/**
 * 把对局对象转成 replay_features 认得的「一行记录」：
 * 只需要 seat / level / hand(完整对象) / partner / opponents / played / prevPlay / lastPlaySeat。
 * recordFromGame 的 v1 版本已有同样逻辑，这里复用它的输出 + 补 played。
 */
export function rowFromGame(g, seat) {
  const partner = (seat + 2) % 4;
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const hand = g.hands[seat] || [];
  const lp = g.lastPlay;
  const self = g.seatPlays ? undefined : undefined;
  void self;
  const playedIds = [];
  for (const h of g.history || []) {
    if (h && h.action === 'play' && Array.isArray(h.cards)) for (const c of h.cards) playedIds.push(c.id);
  }
  return {
    seat,
    level: g.level,
    hand: hand.map((c) => c.id),
    partner: (g.hands[partner] || []).length,
    opponents: opps.map((s) => (g.hands[s] || []).length),
    prevPlay: lp ? { type: lp.info?.type, power: lp.info?.power ?? 0, size: lp.cards?.length ?? 1 } : null,
    lastPlaySeat: g.lastPlaySeat ?? null,
    played: playedIds,
  };
}

/**
 * 预测「我方赢面」∈ [0,1]（越接近 1 越好）。model 为 null 时返回 0.5。
 */
export function predictValue2(model, row) {
  if (!model) return 0.5;
  const f = seatFeatures(row);
  const names = model.featureNames;
  let z = model.bias || 0;
  for (let k = 0; k < names.length; k++) {
    const v = f[names[k]];
    if (Number.isFinite(v)) z += model.weights[k] * v;
  }
  return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));
}

/** 便利封装：从对局对象直接预测 */
export function valueOfGame(model, g, seat) {
  return predictValue2(model, rowFromGame(g, seat));
}
