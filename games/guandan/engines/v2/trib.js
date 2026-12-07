// v2「谋定 Tactician」贡还策略层 —— 已上移为 L0 基础设施（P1 阶段 2）。
//
// 2026-12-07 全面上移：贡还规则校验、强制选牌、兜底选牌、知识策略、任务推进
// 全部在 games/guandan/tribute.js。本文件保留为转调 shim（证据链，不删）。
export {
  chooseReturn, chooseTributeAction, pickTributeCard, pickReturnCard,
  aiTributeCard, validateTribute, advanceTributeTask,
} from '../../tribute.js';
