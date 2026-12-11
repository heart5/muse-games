// 共享决策基座（能力积木）：v1/v2 两引擎共用的"客观决策参数与硬规则"。
//
// ── 为什么独立 ──────────────────────────────────────────────────────
// 2026-12-11 v2 独立工程（定位 B）的共同前置：v2 无论走"共享 MCTS"还是
// "纯知识启发式"路线，都需要 CFG（档位配置）与 shouldYieldToPartner（队友让权），
// 但两者此前卡在 engines/v1/decision.js 私有作用域里，v2 只能整包 import v1 决策。
// 这里把它们抽成共享基座，v1/v2 都能合规引用，不构成 v2 对 v1 的依赖。
//
// 本文件内容从 decision.js 逐字迁出（仅 import 路径调整），零行为变化：
//   · CFG / tierCfg / effectiveCfg  —— 档位配置与本次决策的有效覆盖
//   · TYPE_HARDNESS / BOMB_TYPES / isBombType —— 牌型客观属性
//   · shouldYieldToPartner —— 队友让权硬规则（v1 与 ai_mcts 共用口径）
//
// 依赖方向（单向无环）：capabilities.js(只读镜像) → 本模块 → v1 decision / ai_mcts / v2
// 牌力口径不在此文件内联；本模块只用牌型 type 字符串，不含牌力数值字面量（铁律 12）。
import { STYLE_CFG_KNOBS } from '../../capabilities.js';

// ── 五档配置（原 decision.js:18-29）────────────────────────────────
const CFG = {
  // 设计原则（依据实测）：
  //   · 弱档 = 信息少 + 随机性大；强档 = 多一项能力，而不是靠调参
  //   · 实测负收益、已删除的做法：用记牌「加分/扣分」、残局「留必胜手收口」、重省牌纪律
  //   · noise 是分数扰动幅度（±30×noise 分）
  1: { mode: 'naive',  noise: 0.60, decomp: false, teamplay: false, endgame: false, countCards: false, blockAt: 0, bombFloor: 0.10, bombGuard: false, tieEps: 0,  thrift: 0 },
  // tier2 bombFloor 0.45→0.8：任务⑦报告 P1-stage1b-bombfloor-verify + McNemar 16:1 p<0.05 + A/B tier2/v2 400对=46.9%[43.4,50.3] 强度中性；-46% suggestPlayFail_aggressive 弱点
  2: { mode: 'simple', noise: 0.30, decomp: false, teamplay: true,  endgame: false, countCards: false, blockAt: 0, bombFloor: 0.80, bombGuard: true,  tieEps: 0,  thrift: 0 },
  3: { mode: 'decomp', noise: 0.16, decomp: true,  teamplay: true,  endgame: true,  countCards: false, blockAt: 3, bombFloor: 0.65, bombGuard: true,  tieEps: 0,  thrift: 0 },
  4: { mode: 'decomp', noise: 0.08, decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 4, bombFloor: 0.80, bombGuard: true,  tieEps: 8,  thrift: 0, singleDigest: 6, mcts: true, mctsWorlds: 25, mctsBudget: 80, belief: false }, // 高手：MCTS 均匀采样（原基线）
  5: { mode: 'decomp', noise: 0,    decomp: true,  teamplay: true,  endgame: true,  countCards: true,  blockAt: 5, bombFloor: 0.50, bombGuard: true,  tieEps: 12, thrift: 0.2, singleDigest: 6, mcts: true, mctsWorlds: 25, mctsBudget: 80, belief: true }, // 大师：MCTS + 信念世界采样
};

// 牌型的「难压程度」：越难被压，领出时越有价值（原 decision.js:32-34）
const TYPE_HARDNESS = {
  plate: 5, consecutive_pairs: 4, straight: 3, triple: 2, pair: 1, single: 0,
};

function tierCfg(tier) {
  const t = typeof tier === 'number' ? tier : Number(tier) || 2;
  return CFG[Math.max(1, Math.min(5, Math.floor(t)))] || CFG[2];
}

// ── L1-2：本次决策的有效配置（局部覆盖，不改全局 CFG）────────────
const STYLE_DEBUG = process.env.GD_STYLE_DEBUG === '1';
function effectiveCfg(tier, styleKnobs) {
  const base = tierCfg(tier);
  if (!styleKnobs || typeof styleKnobs !== 'object') return base;
  const cfg = { ...base };
  for (const k of Object.keys(styleKnobs)) {
    if (k === 'topNext') {
      // CFG 无对应键：本步只忽略并记 debug，不接决策（L1-4 再校准）。
      if (STYLE_DEBUG) console.warn(`[style] topNext 忽略：CFG 无对应键（本次决策不影响）`);
      continue;
    }
    if (!STYLE_CFG_KNOBS.includes(k)) {
      if (STYLE_DEBUG) console.warn(`[style] 未知旋钮 ${k} 忽略`);
      continue;
    }
    cfg[k] = styleKnobs[k]; // bool / 数值原样替换，不插值
  }
  // bombGuard 联动：blockAt>0 时 bombGuard=true（沿用 CFG 既有语义）。
  // 无论 blockAt 来自档位还是覆盖，只要最终 >0 就强制开守卫。
  if (cfg.blockAt > 0) cfg.bombGuard = true;
  return cfg;
}

const BOMB_TYPES = new Set(['bomb', 'four_kings', 'straight_flush']);
function isBombType(t) { return t === 'bomb' || t === 'four_kings' || t === 'straight_flush'; }

/**
 * 队友让权判定（统一口径，2026-12-03）。
 * 背景：三层引擎原先各用「队友手牌 <= 5/6 才让」的粗糙阈值，导致
 * 每局平均 4 次同队互压，甚至出现「用炸弹炸队友的顺子」。
 *
 * 三条硬规则（任一命中即让过）：
 *   P1 绝不炸队友：队友持有当前最大牌时，炸弹一律不出（除非能一把走完）；
 *   P2 队友安全时让权：场上对手最少手牌 >= 队友手牌，队友没有被打压的风险；
 *   P3 队友快走完：队友手牌 <= 5 张（原有规则，保留）。
 *
 * @returns {{pass: boolean, reason?: string}}
 */
export function shouldYieldToPartner(game, seat, playCards = null) {
  const partner = (seat + 2) % 4;
  const lp = game.lastPlay;
  if (!lp || lp.seat !== partner) return { pass: false };   // 不是队友的牌面，不适用
  const partnerHand = (game.hands[partner] || []).length;
  const myHand = (game.hands[seat] || []).length;
  // 精准识别炸弹：优先看牌型 info.type；无 info 时按「同点数 4 张及以上」判断，
  // 不能用「张数 >= 4」——顺子/钢板/连对也会超过 4 张，会被误判。
  const playsBombCheck = () => {
    if (!Array.isArray(playCards) || playCards.length < 4) return false;
    if (playCards.info && playCards.info.type) return BOMB_TYPES.has(playCards.info.type);
    const real = playCards.filter((c) => !(c.suit === '♥' && String(c.rank) === String(game.level)));
    const ranks = new Set(real.map((c) => String(c.rank)));
    return ranks.size === 1 && playCards.length >= 4;   // 四张及以上同点数
  };
  // 2026-12-11 缺陷修复（实验开关 GD_FIX_YIELD_BOMB，默认 0 = 保留原行为）：
  //   原代码把 IIFE 赋给 playsBomb 却漏了调用括号 ()，得到的是函数对象、恒 truthy，
  //   导致「绝不炸队友」分支永远命中——队友领出时无条件让权，哪怕手里不是炸弹、
  //   哪怕对手临门也不拦。这正是"残局不顶牌"的一个真实机制。
  //   关：playsBomb = 函数对象（truthy），与修复前逐字节等价；
  //   开：playsBomb = playsBombCheck() 的布尔结果，按真实牌型判断。
  const playsBomb = process.env.GD_FIX_YIELD_BOMB === '1'
    ? playsBombCheck()
    : playsBombCheck;

  // P0 能一把走完 → 通常不让（但要区分：抢走队友的牌权可能不划算）
  //   掼蛋按队伍升级：自己头游 + 队友二游 = 升 3 级，与「队友头游 + 自己二游」相同。
  //   因此当队友已经领先（我压过去也拿不到更好的名次收益）时，用炸弹抢这一手是纯浪费。
  if (Array.isArray(playCards) && playCards.length === myHand && myHand > 0) {
    const isBombFinish = myHand >= 4;
    // 队友当前是最大牌且手牌不多 → 让他走，我保住炸弹
    if (isBombFinish && partnerHand <= myHand) return { pass: true, reason: '留炸弹，让队友走' };
    return { pass: false };
  }

  // P1 绝不炸队友（例外：对手已到「走牌警戒线」，宁可炸队友也不能放对手走）
  if (playsBomb) {
    const opps1 = [(seat + 1) % 4, (seat + 3) % 4];
    const oppMin1 = Math.min(...opps1.map((s) => (game.hands[s] || []).length));
    if (oppMin1 <= 2) return { pass: false };   // 对手 1~2 张：必须拦
    return { pass: true, reason: '不炸队友' };
  }

  // P2 队友安全：对手最少手牌 >= 队友手牌 → 队友目前最大没人能压，让
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const oppMin = Math.min(...opps.map((s) => (game.hands[s] || []).length));
  if (oppMin <= 2) return { pass: false };      // 对手 1~2 张：任何时候都要压
  if (oppMin >= partnerHand) {
    return { pass: true, reason: '队友领先且安全' };
  }

  // P3 队友快走完
  if (partnerHand <= 5) {
    return { pass: true, reason: '队友快走完' };
  }

  return { pass: false };
}

export function styleToTier(style) {
  if (typeof style === 'number') return Math.max(1, Math.min(5, style));
  switch (String(style)) {
    case 'aggressive': return 3;
    case 'conservative': return 2;
    case 'balanced': return 3;
    default: return 2;
  }
}

export { CFG, tierCfg, effectiveCfg, TYPE_HARDNESS, BOMB_TYPES, isBombType };
