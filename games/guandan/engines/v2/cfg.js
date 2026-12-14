// v2「谋定」专属档位配置表（v2-only CFG）
//
// ── 来源与目的（2026-12-14）───────────────────────────────────────────
// 本文件从 games/guandan/engines/shared/decision_base.js:18-64 逐字复制而来
// （CFG 表 + tierCfg + effectiveCfg，数值一字未改），只是 import 路径指向
// capabilities.js 的 STYLE_CFG_KNOBS（能力层，继续共享）。
// 起因：v2 虽已零 v1 代码依赖，但档位表仍与 v1 共用同一张 CFG，
// 改 v1 档位会悄悄改 v2。从本文件起，v2 调档只动这里，不影响 v1。
//
// ── 起点快照（shared/decision_base.js:19-30，2026-12-14 复制）─────────
//   1: naive  / noise .60 / bombFloor .10 / blockAt 0
//   2: simple / noise .30 / bombFloor .80 / blockAt 0
//   3: decomp / noise .16 / bombFloor .65 / blockAt 3
//   4: decomp / noise .08 / bombFloor .80 / blockAt 4 / tieEps 8 / singleDigest 6 / mctsWorlds 25 / mctsBudget 80
//   5: decomp / noise 0   / bombFloor .50 / blockAt 5 / tieEps 12 / thrift .2 / singleDigest 6 / mctsWorlds 25 / mctsBudget 80 / belief true
// 此后 v1 改档与 v2 无关；v2 改档亦不回写 v1。
//
// ── 遗留（本步禁止顺手改，属独立 A/B）────────────────────────────────
// v2/base.js:188 注入 MCTS 的 policy.shouldYield 仍指向 shared 的 v1 口径
// shouldYieldToPartner；切到 shouldYieldToPartnerV2 是行为变更，需单独立项
// A/B（或走治理例外），本文件只负责"档位表归 v2 自己"。
import { STYLE_CFG_KNOBS } from '../../capabilities.js';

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

function tierCfg(tier) {
  const t = typeof tier === 'number' ? tier : Number(tier) || 2;
  return CFG[Math.max(1, Math.min(5, Math.floor(t)))] || CFG[2];
}

// ── L1-2：本次决策的有效配置（局部覆盖，不改全局 CFG）────────────────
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

export { CFG, tierCfg, effectiveCfg };
