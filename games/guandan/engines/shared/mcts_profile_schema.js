// MCTS profile schema 校验（P0 · 结构健壮性 · 2026-12-16）
//
// 背景：原 resolveProfile() 只做「已知键浅合并」，非法值（rolloutPolicy 非法串、
//       topK 负数/非整数、payoff NaN）会被静默接受并污染搜索。本模块把校验集中：
//       · 合法 profile → 原样使用（逐字节等价，保护既有 400 对结论）
//       · 非法值      → 该键回退 DEFAULT_MCTS_PROFILE 对应默认
//
// 治理铁律 15：默认逐字节等价。校验器对 DEFAULT_MCTS_PROFILE 本身及所有合法输入
// 必须是恒等变换；只有非法键才替换为默认，不改变任何合法行为。

// 已知 rollout 档位：tier2/tier3 走 policy.decide 档位路径（见 mcts.js greedyMove），
// 其它字符串走 cheapMove 快速贪心。留空字符串非法。
const KNOWN_ROLLOUT_POLICIES = new Set(['tier2', 'tier3', 'greedy', 'heuristic']);

const PAYOFF_KEYS = [
  'rankFirst', 'rankSecond', 'rankLose', 'oppFinish', 'rankStep', 'handDiffWeight',
];

/**
 * 校验并规范化一个 MCTS profile：返回新对象，合法字段原值保留，非法字段回退默认。
 * 传入 null/undefined/非对象 → 直接返回 DEFAULT_MCTS_PROFILE 引用（与旧 resolveProfile 一致）。
 *
 * @param {object|null} profile
 * @param {object} defaults 默认表（测试可注入；生产由 mcts.js 传 DEFAULT_MCTS_PROFILE）
 * @returns {object} 规范化 profile（形状固定：payoff 六键 + rolloutPolicy + blockOppLeftMax + topK）
 */
export function normalizeMctsProfile(profile, defaults) {
  if (!profile || typeof profile !== 'object') return defaults;

  const d = defaults;
  // payoff：六个子键必须都是有限数；非法键单独落回默认（部分覆盖合法）。
  const rawPayoff = (profile.payoff && typeof profile.payoff === 'object') ? profile.payoff : {};
  const payoff = {};
  for (const k of PAYOFF_KEYS) {
    const v = rawPayoff[k];
    payoff[k] = Number.isFinite(v) ? v : d.payoff[k];
  }

  // rolloutPolicy：合法档位字符串原样保留；非法串/非字符串回退默认。
  const rp = profile.rolloutPolicy;
  const rolloutPolicy = (typeof rp === 'string' && KNOWN_ROLLOUT_POLICIES.has(rp))
    ? rp : d.rolloutPolicy;

  // blockOppLeftMax：非负整数；topK：正整数。
  const bom = profile.blockOppLeftMax;
  const blockOppLeftMax = Number.isInteger(bom) && bom >= 0 ? bom : d.blockOppLeftMax;
  const tk = profile.topK;
  const topK = Number.isInteger(tk) && tk > 0 ? tk : d.topK;

  return { payoff, rolloutPolicy, blockOppLeftMax, topK };
}

/** 兼容别名：语义同 normalizeMctsProfile。 */
export function validateMctsProfile(profile, defaults) {
  return normalizeMctsProfile(profile, defaults);
}

export { KNOWN_ROLLOUT_POLICIES, PAYOFF_KEYS };
