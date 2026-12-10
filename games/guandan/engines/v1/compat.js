// COMPAT BRIDGE: v2 回落用；v2 自有决策核心落地后删除本文件及 v2/index.js 的唯一 import。
export { decide as fallbackDecide } from './decision.js';
