// Guandan-IS-MCTS v1「磐石 Bedrock」——外观模块（facade）
//
// 引擎核心仍留在冻结文件 ai.js / ai_mcts.js / belief.js / endgame.js 里，
// 本模块只提供「引擎元数据 + 统一接口」，转调时逐字不改参数与行为，
// 确保 tier5 vs tier3 ≈77%、identify 58/58 的基线不被触碰。
import { decide as coreDecide, setRng as coreSetRng, TIERS as CORE_TIERS, CFG as CORE_CFG } from './decision.js';
import { decideTributeFor } from '../../tribute.js';

export const id = 'v1';
export const name = '磐石 Bedrock';
export const meta = Object.freeze({
  id,
  name,
  label: 'Guandan-IS-MCTS v1',
  core: 'ai.js + ai_mcts.js + belief.js + endgame.js',
  capabilities: ['is-mcts', 'heuristic-candidates', 'belief', 'endgame', 'payoff-hands'],
  baseline: 'tier5 vs tier3 ≈ 77%',
  frozen: true,
});

/**
 * 统一决策接口。新引擎必须实现同样签名：
 *   decide(game, seat, tier=2, styleKnobs?) -> { action:'play'|'pass', cards? }
 * @param {object} game
 * @param {number} seat
 * @param {number|string} tier 1..5
 * @param {object} [styleKnobs] 本次决策的风格旋钮覆盖集（L1-2 真传给 core）
 */
export function decide(game, seat, tier = 2, styleKnobs) {
  return coreDecide(game, seat, tier, styleKnobs);
}

// 把随机源透传给冻结的 core（对打台/单测靠它复现）
export function setRng(fn) {
  coreSetRng(fn);
}

// 暴露只读 CFG 视图，供对打台关闭时间预算保证可复现（不修改 core）
export function config() {
  return CORE_CFG;
}

export const tiers = CORE_TIERS;

/**
 * 贡还阶段专用口（P1 阶段 2：贡还上移，2026-12-07）。
 * 默认不接策略（返回 null）→ ws.js 走内置 aiTributeCard，线上行为逐字节不变。
 * 仅 GD_V1_TRIBUTE=1 时启用 L0 共享的还贡策略，供配对 A/B 验证；
 * 进贡无选择权，仍由 game.js 强制取最大牌。
 */
export function decideTribute(game, seat) {
  return decideTributeFor(game, seat, process.env.GD_V1_TRIBUTE === '1');
}
