// 引擎注册表：把「引擎」变成可按 id 点名的对象。
// v1 磐石（搜索驱动，冻结基线）与 v2 谋定（知识驱动，P1）并列可选。
import * as v1 from './v1.js';
import * as v2 from './v2.js';
// R2 重构：v3net 已判死（治理简报 §28），注销 registry；代码仅在 legacy/pre-genesis tag 中留档。

const registry = new Map();

export function registerEngine(mod) {
  if (!mod || !mod.id || typeof mod.decide !== 'function') {
    throw new Error('registerEngine: 需要 { id, decide } 的引擎模块');
  }
  registry.set(mod.id, mod);
  return mod;
}

// 默认注册 v1，且是唯一默认引擎；v2 以实验版并列。
registerEngine(v1);
registerEngine(v2);
export const DEFAULT_ENGINE = v1.id;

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
 * 按引擎 id 决策。未知 id 回退到默认引擎（v1），保证向后兼容。
 * @param {string} id 引擎 id
 * @param {object} game
 * @param {number} seat
 * @param {number|string} tier
 */
export function decideWith(id, game, seat, tier = 2) {
  return getEngine(id).decide(game, seat, tier);
}

/**
 * 三轴接口预留（L1 用；当前零行为变化）。
 * decide(game, seat, strength, style) → 现依次映射为
 *   strength → tier（strengthToTier）、style → no-op（normalizeStyle 仅校验）
 * 然后原样转调 decideWith。平台仍用 decideWith，不受影响。
 * L1 会话可在此接入 STYLE_PRESETS，无需改平台/引擎本体。
 */
import { strengthToTier, normalizeStyle } from '../capabilities.js';
export function decideWithAxes(id, game, seat, strength = 2, style = 'balanced') {
  const tier = strengthToTier(strength);
  normalizeStyle(style); // 当前只归一校验，不注入任何旋钮
  return decideWith(id, game, seat, tier);
}
