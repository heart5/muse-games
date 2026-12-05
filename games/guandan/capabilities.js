// L0 共享服务：能力 / 风格契约（数据，不是决策逻辑）。
//
// 目的：L1 三轴解耦前，先把「智力档位到底开了什么能力」从 ai.js 的 CFG 里
// 抽成可引用、可审计的数据；风格轴只定义 schema 与默认档，不做任何行为修改。
//
// 铁律：本文件是**只读镜像**。当前 CFG 仍是唯一运行时来源；本表不得反过来
// 驱动决策，等 L1 会话明确切换后才生效。改 CFG 必须同步本表并更新契约。

// 五档能力矩阵（逐项抄自 ai.js CFG，含数值旋钮；仅作契约/文档用途）
export const TIER_CAPABILITIES = Object.freeze({
  1: Object.freeze({ mode: 'naive',   noise: 0.60, decomp: false, teamplay: false, endgame: false, countCards: false, blockAt: 0, bombFloor: 0.10, bombGuard: false, tieEps: 0,  thrift: 0,   mcts: false, belief: false }),
  2: Object.freeze({ mode: 'simple',  noise: 0.30, decomp: false, teamplay: true,  endgame: false, countCards: false, blockAt: 0, bombFloor: 0.45, bombGuard: true,  tieEps: 0,  thrift: 0,   mcts: false, belief: false }),
  3: Object.freeze({ mode: 'decomp',  noise: 0.16, decomp: true,  teamplay: true,  endgame: true,  countCards: false, blockAt: 3, bombFloor: 0.65, bombGuard: true,  tieEps: 0,  thrift: 0,   mcts: false, belief: false }),
  4: Object.freeze({ mode: 'decomp',  noise: 0.08, decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 4, bombFloor: 0.80, bombGuard: true,  tieEps: 8,  thrift: 0,   mcts: true,  mctsWorlds: 25, mctsBudget: 80, belief: false }),
  5: Object.freeze({ mode: 'decomp',  noise: 0,    decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 5, bombFloor: 0.50, bombGuard: true,  tieEps: 12, thrift: 0.2, mcts: true,  mctsWorlds: 25, mctsBudget: 80, belief: true }),
});

export const TIER_IDS = Object.freeze(Object.keys(TIER_CAPABILITIES).map(Number));

// 风格旋钮 schema（L1 将把其中几项从 CFG 抽出）；当前全部为 no-op 默认。
export const STYLE_KNOBS = Object.freeze(['bombFloor', 'blockAt', 'teamplay', 'thrift', 'noise', 'topNext']);

// 三档风格预设占位：balanced 为当前行为的恒等映射；aggressive/conservative
// 的具体旋钮值待 L1 用真实错牌数据（570/99/699/219 四类）校准后填入。
export const STYLE_PRESETS = Object.freeze({
  balanced:     Object.freeze({}),
  aggressive:   Object.freeze({}),
  conservative: Object.freeze({}),
});
export const STYLE_IDS = Object.freeze(Object.keys(STYLE_PRESETS));
export const DEFAULT_STYLE = 'balanced';

/** strength（数字 1-5 或 'tier3' 形式）→ tier 数字；非法值回退 2。 */
export function strengthToTier(strength) {
  if (typeof strength === 'number') return Math.max(1, Math.min(5, Math.floor(strength)));
  const m = /^tier([1-5])$/i.exec(String(strength ?? ''));
  if (m) return Number(m[1]);
  const n = Number(strength);
  return Number.isFinite(n) && n >= 1 && n <= 5 ? Math.floor(n) : 2;
}

/** 风格 id 归一；未知值回退 balanced。当前不参与决策。 */
export function normalizeStyle(style) {
  return STYLE_PRESETS[style] ? style : DEFAULT_STYLE;
}
