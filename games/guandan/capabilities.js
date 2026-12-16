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
  // tier2 bombFloor 0.45→0.8：任务⑦报告 P1-stage1b-bombfloor-verify + McNemar 16:1 p<0.05 + A/B tier2/v2 400对=46.9%[43.4,50.3] 强度中性；-46% suggestPlayFail_aggressive 弱点
  2: Object.freeze({ mode: 'simple',  noise: 0.30, decomp: false, teamplay: true,  endgame: false, countCards: false, blockAt: 0, bombFloor: 0.80, bombGuard: true,  tieEps: 0,  thrift: 0,   mcts: false, belief: false }),
  3: Object.freeze({ mode: 'decomp',  noise: 0.16, decomp: true,  teamplay: true,  endgame: true,  countCards: false, blockAt: 3, bombFloor: 0.65, bombGuard: true,  tieEps: 0,  thrift: 0,   mcts: false, belief: false }),
  4: Object.freeze({ mode: 'decomp',  noise: 0.08, decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 4, bombFloor: 0.80, bombGuard: true,  tieEps: 8,  thrift: 0,   mcts: true,  mctsWorlds: 25, mctsBudget: 80, belief: false }),
  5: Object.freeze({ mode: 'decomp',  noise: 0,    decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 5, bombFloor: 0.50, bombGuard: true,  tieEps: 12, thrift: 0.2, mcts: true,  mctsWorlds: 25, mctsBudget: 80, belief: true }),
});

export const TIER_IDS = Object.freeze(Object.keys(TIER_CAPABILITIES).map(Number));

// 风格旋钮 schema（L1 将把其中几项从 CFG 抽出）；当前全部为 no-op 默认。
//
// 取值语义（与 ai.js CFG 同义；AI 本体读 CFG，这里只做契约/校验）：
//   bombFloor  炸弹出牌阈值 / 炸弹保留概率
//   blockAt    对手剩 N 张起拦牌（0=关）；与 bombGuard 联动，blockAt>0 时 bombGuard 应同步 true
//   teamplay   队友领先时让权
//   thrift     省牌纪律强度（0=关）
//   noise      分数扰动幅度（1 档 0.6 → 5 档 0）
//   topNext    领出策略位（CFG 当前无此键；出现即新增键，不覆盖既有值）
export const STYLE_KNOBS = Object.freeze(['bombFloor', 'blockAt', 'teamplay', 'thrift', 'noise', 'topNext']);

// 已接入 CFG 的旋钮（决策层实际可覆盖的子集）——**单一真源**。
// 为什么不直接用 STYLE_KNOBS 判断：topNext 在契约里存在（对外可声明），
// 但 ai.js 的 CFG 尚无对应键，必须被显式忽略而不是"未知键"。
// 将来 topNext 接入 CFG 时：只把它移进本数组即可，ai.js 无需改动。
// 不变式：STYLE_CFG_KNOBS ⊂ STYLE_KNOBS（check_style_axes 的 F 组断言）。
export const STYLE_CFG_KNOBS = Object.freeze(['bombFloor', 'blockAt', 'teamplay', 'thrift', 'noise']);

// ── v3 潜渊（guandan-rl）能力声明（A2 · 2026-12-16）──────────────────────
// v3 走 Python/RL 主路径，风格轴与 MCTS profile 对决策实际无效；这里只做**声明**，
// 不进 TIER_CAPABILITIES（不改任何 tier 行为）、不进 STYLE_CFG_KNOBS（check_style_axes F 组
// 的 STYLE_CFG_KNOBS ⊂ STYLE_KNOBS 不变式不受影响）。tags 与改动前 v3.js meta.capabilities
// 逐字节一致，真源落此处供引擎 meta 复用（单一真源）。
export const V3_CAPABILITIES = Object.freeze({
  tags: Object.freeze(['deep-rl', 'neural-policy', 'guandan-rl']),
  mctsProfileConsumed: false, // RL 主路径不消费 MCTS profile（V3_PROFILE 仅结构对齐）
  styleKnobsConsumed: false,  // 风格轴对 RL 主路径无效（B2 需单独立项 + A/B）
});

// 覆盖集语义（L1-1 立规矩，L1-4 校准前不变）：
//   某个键**不出现** → 该风格对这个旋钮不作主张，沿用该局 CFG（tier 决定的值）；
//   某个键**出现**   → 用预设值覆盖 CFG（bool/数值原样替换，不做插值）。
//   覆盖集只能含 STYLE_KNOBS 里的键；∈{} ⇔ 恒等映射（任何 tier 下都不改变行为）。
// 三档风格预设：
//   balanced = 恒等映射（空覆盖集）：这是当前生产行为的承诺，也是非法 style 的回退目标。
//   aggressive = 空对象占位：L1-4 只填了 conservative；aggressive 暂无数据支撑，禁止猜值。
//   conservative = L1-4 用真人配对样本（362 条 / 22 局）校准后填入，每个旋钮均有证据：
//     · bombFloor 0.8  —— 吻合率单调递增（0.1→33.1% … 0.8→43.6%），McNemar 16:1 p<0.05；
//                          单旋钮 A/B tier2/v2 400 对 = 46.9% [43.4,50.3]，p=0.08 强度中性。
//     · noise     0.16 —— 吻合率单调递减（0.6→35.1% … 0→41.7%），McNemar 0.6 vs 0 25:8 p<0.05；
//                          单旋钮 A/B tier2/v2 400 对 = 58.5% [55.1,61.9]，变强（治理铁律10 只约束
//                          「档位不侵入决策」，风格改强度已由总控裁决接受）。
//     · 仅含这 2 个旋钮；blockAt/thrift 无信号、teamplay tier2 默认已 true（最优），不动。
//   详见 docs/guandan-l1-archive.md §5.9 与 tools/ab_styleknob.mjs。
export const STYLE_PRESETS = Object.freeze({
  balanced:     Object.freeze({}), // 恒等映射：不覆盖任何旋钮 = 沿用 CFG
  aggressive:   Object.freeze({}), // 占位：暂无数据支撑，禁止猜值
  conservative: Object.freeze({ bombFloor: 0.8, noise: 0.16 }), // L1-4 校准（有据）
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

/**
 * 是否为已知风格 id。只用**自有键**判断：STYLE_PRESETS 是普通字面量对象，
 * 继承自 Object.prototype，朴素的 `STYLE_PRESETS[x]` 会让 'constructor'/'toString'/
 * 'valueOf'/'__proto__' 等原型键被当成合法风格（resolveStyleKnobs 因此返回 `{ ...函数 }` = {}，
 * 却是走了「已知」分支、不告警）。L1-3 起 style 来自客户端/DB，必须按自有键判定。
 */
const isOwnStyle = (style) => typeof style === 'string' && Object.hasOwn(STYLE_PRESETS, style);

/** 风格 id 归一；未知值（含 null/数字/对象/原型键）回退 balanced。当前不参与决策。 */
export function normalizeStyle(style) {
  return isOwnStyle(style) ? style : DEFAULT_STYLE;
}

// 非法 style 只 warn 一次（按值去重）：决策每帧都可能调，刷屏会淹没日志。
const warnedStyles = new Set();

/**
 * 纯函数：风格 → 旋钮覆盖集（返回新对象，调用方可安全持有/修改）。
 *   balanced      → {}（恒等映射）
 *   未知 / 非法值  → {} 并 console.warn 一次（同一值只警告一次）
 *   空占位风格     → {} 且 warn 一次「尚未校准」，避免误以为已生效
 * 不修改任何全局状态（除去重警告表），不读 CFG，不做插值。
 * @param {string} style
 * @returns {Object<string, boolean|number>} 覆盖集，键 ⊆ STYLE_KNOBS
 */
export function resolveStyleKnobs(style) {
  // 非法值描述：String(v) 对 Object.create(null) / Symbol 会抛 TypeError，
  // 而本函数位于决策热路径上，绝不能因脏数据抛错 → 兜底成类型名。
  const desc = describeStyle(style);
  if (!isOwnStyle(style)) {
    const key = `unknown:${desc}`;
    if (!warnedStyles.has(key)) {
      warnedStyles.add(key);
      console.warn(`[capabilities] 未知风格 "${desc}" → 回退 ${DEFAULT_STYLE}（空覆盖集）`);
    }
    return {};
  }
  if (style !== DEFAULT_STYLE && Object.keys(STYLE_PRESETS[style]).length === 0) {
    const key = `uncalibrated:${style}`;
    if (!warnedStyles.has(key)) {
      warnedStyles.add(key);
      console.warn(`[capabilities] 风格 "${style}" 尚未校准（L1-4 前为空占位）→ 当前等同 ${DEFAULT_STYLE}`);
    }
  }
  return { ...STYLE_PRESETS[style] };
}

/** 任意值 → 可安全写进日志的短描述（永不抛错）。 */
function describeStyle(v) {
  if (typeof v === 'string') return v.slice(0, 40);
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'symbol') return v.toString().slice(0, 40);
  try { return `${typeof v}:${String(v).slice(0, 40)}`; } catch { return typeof v; }
}
