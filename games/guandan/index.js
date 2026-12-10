// L1 公共门面（Facade）：平台层（platform/*）统一从这里 import 内核能力，
// 不直接依赖 game.js / ai.js / engines/index.js / capabilities.js 等具体模块。
//
// 目的：内核模块重命名/调签名时，只需改这一处 re-export，平台层不用跟着改。
// 注意：这里只是 re-export，不含任何逻辑，不改变行为；也不新增引擎/风格工厂
// （getEngine / normalizeStyle 本就是工厂，此处一并导出）。
//
// 治理：本文件为新增门面（P-3 接线层），不在 L0_CONTRACT 保护清单内；
// 被 re-export 的源模块仍受各自契约保护。

// ── 游戏规则与流程 ────────────────────────────────
export { PHASE, createGame, play, submitTribute, aiTributeCard } from './game.js';

// ── 决策（v1 引擎底座）────────────────────────────
export { decide } from './engines/v1/decision.js';

// ── 引擎工厂与三轴决策入口 ────────────────────────
export { getEngine, listEngines, decideWith, decideWithAxes } from './engines/index.js';

// ── 风格轴工厂 ────────────────────────────────────
export { normalizeStyle, resolveStyleKnobs } from './capabilities.js';
