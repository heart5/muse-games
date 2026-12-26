// 引擎注册表：把「引擎」变成可按 id 点名的对象。
// v2 谋定（知识驱动，P1）保留为 v3 的唯一运行时兜底；v1 磐石已退出生产 registry，
// 源码仅作离线冻结基线保留（tools/* 离线对打台直接 import，生产不再注册）。
import * as v2 from './v2.js';
// v3 潜渊：guandan-rl 学习型引擎（HTTP 调 HCX 常驻决策服务）。2026-12-16 起为默认引擎（对 v1 92.3% / v2 90.5%）。
import * as v3 from './v3.js';
// R2 重构：v3net 已判死（治理简报 §28），注销 registry；代码仅在 legacy/pre-genesis tag 中留档。
import { strengthToTier, resolveStyleKnobs } from '../capabilities.js';

const registry = new Map();

export function registerEngine(mod) {
  if (!mod || !mod.id || typeof mod.decide !== 'function') {
    throw new Error('registerEngine: 需要 { id, decide } 的引擎模块');
  }
  registry.set(mod.id, mod);
  return mod;
}

// 生产仅注册 v3 潜渊（默认，2026-12-16 用户拍板）与 v2 谋定（唯一兜底）；
// 未知 id 一律回退 DEFAULT_ENGINE，不抛错。v1 不注册。
registerEngine(v2);
registerEngine(v3);
export const DEFAULT_ENGINE = v3.id;

export function getEngine(id = DEFAULT_ENGINE) {
  return registry.get(id) || registry.get(DEFAULT_ENGINE);
}

export function listEngines() {
  return [...registry.values()].map((e) => ({
    id: e.id,
    name: e.name,
    label: e.meta?.label || e.name,
    capabilities: e.meta?.capabilities || [],
  }));
}

/**
 * 按引擎 id 决策。未知 id 回退到默认引擎（DEFAULT_ENGINE = v3），保证向后兼容。
 * @param {string} id 引擎 id
 * @param {object} game
 * @param {number} seat
 * @param {number|string} tier
 * @param {object} [styleKnobs] 风格旋钮覆盖集（见 capabilities.resolveStyleKnobs）。
 *   不传 = 无覆盖（恒等映射）。引擎模块签名：decide(game, seat, tier, styleKnobs)。
 */
export function decideWith(id, game, seat, tier = 2, styleKnobs) {
  return getEngine(id).decide(game, seat, tier, styleKnobs);
}

/**
 * 三轴接口（L1）：decide(game, seat, strength, style, styleKnobs)。
 *   strength → tier（strengthToTier）
 *   style    → 旋钮覆盖集（resolveStyleKnobs：balanced → {}）
 *   styleKnobs 作为第 5 参**真传给**决策层，不再丢弃。
 * L1-1 里决策层允许暂时忽略第 5 参 → 零行为变化；
 * L1-2 起由决策层消费。**当前 style 仍不影响任何决策结果。**
 */
export function decideWithAxes(id, game, seat, strength = 2, style) {
  // L1-3b：style **不再有默认值**（原为 'balanced'）。不传 = 调用方漏传风格，直接报错。
  // 原因（见 reports L1-3b）：引擎层既不知道「房间业务默认（platform/lobby.js DEFAULT_ROOM_STYLE
  // = aggressive）」，也不该冒充「内核清洗默认（capabilities.DEFAULT_STYLE = balanced）」。
  // 默认值放在引擎层会让两种语义在无人察觉时互相顶替——正是 L1-3b 要消除的分叉。
  if (style === undefined) throw new TypeError('decideWithAxes: style 必传（房间风格或 capabilities.DEFAULT_STYLE）');
  const tier = strengthToTier(strength);
  const styleKnobs = resolveStyleKnobs(style); // 覆盖集；balanced → {}（恒等）
  return decideWith(id, game, seat, tier, styleKnobs);
}
