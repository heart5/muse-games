// L0 共享贡还基础设施（P1 阶段 2：贡还彻底上移，2026-12-07）。
//
// 本模块是贡还**规则**的唯一来源：规则校验、进贡强制选牌、还贡兜底选牌、
// 任务状态推进。还贡「策略」（三原则/双模式）已于 2026-12-11 抽到独立能力积木
// capabilities/tribute_strategy.js（v1/v2 共享、按需插拔），本模块 re-export 兼容。
// game.js 只保留状态容器与流程调度，v1/v2 引擎、线上 ws.js、离线工具经引擎工厂转调。
//
// 设计约束（治理 §二 P-2 / 铁律 12/14）：
//   - 纯函数，不读时钟、不写全局状态、不碰 RNG（除 advanceTributeTask 显式改传入的 task 对象）；
//   - 牌力口径只用 rules.js 的 naturalValue / cardValue / RANKS，不内联牌力字面量；
//   - 返回 { card, reason } 便于复盘与轨迹记录。
//
// 历史资产：还贡三原则/双模式策略原属 engines/v2/trib.js（2026-12-03），
// 2026-12-07 上移为 L0；2026-12-11 再抽为能力积木 capabilities/tribute_strategy.js。
// v2/trib.js 保留为转调 shim（证据链，不删）。
import { naturalValue, cardValue } from './rules.js';
// re-export（下方 :127）不会在模块作用域内创建绑定；decideTributeFor 直接调用
// chooseTributeAction，必须显式 import，否则 v2 还贡抛 ReferenceError 静默卡死。
import { chooseTributeAction } from './capabilities/tribute_strategy.js';

const NV = (c) => naturalValue(c); // 顺子量纲：2→2 ... A→14，王→0（见 evaluation.js:43）；不可用于贡还比大小

// 错误文案：把王的单字 rank 映射为可读文案（其它牌保持原 rank）。导出仅供测试口径核对。
export const rankLabel = (rank) => (rank === '大' ? '大王' : rank === '小' ? '小王' : rank);

// ── 通用工具（纯函数） ──────────────────────────────────────────────
const isJoker = (c) => !!c.isJoker;
const isLevel = (c, level) => !c.isJoker && String(c.rank) === String(level);
// ── 规则层：进贡强制选牌 / 还贡兜底选牌 / 规则校验 ─────────────────

/** 找最大的进贡牌（红桃级牌除外）。口径：大王>小王>级牌>A..2。 */
export function pickTributeCard(hand, level) {
  const candidates = hand.filter((c) => !(c.suit === '♥' && String(c.rank) === String(level)));
  if (candidates.length === 0) return null;
  return candidates.slice().sort((a, b) => cardValue(b, level) - cardValue(a, level))[0];
}

/** 还贡兜底：优先最小的 ≤10 非级牌；整手无 ≤10 时还最小非级牌。 */
export function pickReturnCard(hand, level) {
  const lv = String(level);
  const eligible = hand.filter(
    (c) => !c.isJoker && String(c.rank) !== lv && NV(c) <= 10
  );
  if (eligible.length) {
    return eligible.slice().sort((a, b) => NV(a) - NV(b))[0];
  }
  const nonLevel = hand.filter((c) => !c.isJoker && String(c.rank) !== lv);
  if (nonLevel.length) {
    return nonLevel.slice().sort((a, b) => NV(a) - NV(b))[0];
  }
  // 极端：只剩王/级牌（正常规则下不可能，保证流程不死锁）
  return hand.slice().sort((a, b) => NV(a) - NV(b))[0] || null;
}

/**
 * 规则校验（submitTribute 的唯一判据）。
 * @param given 所收贡牌（还贡时用于「必须严格小于贡牌」校验；缺省则不校验，兼容旧调用）
 * @returns {{ok:boolean, error?:string}}
 */
export function validateTribute(game, seat, card, kind, hand, given) {
  const lv = game.level;
  if (kind === 'tribute') {
    // 进贡强制交最大牌（红桃级牌除外），无选择权。同点数任选其一不影响结果。
    if (card.suit === '♥' && String(card.rank) === String(lv)) {
      return { ok: false, error: '红桃级牌不能进贡' };
    }
    const must = pickTributeCard(hand, lv);
    if (must && String(must.rank) !== String(card.rank)) {
      return { ok: false, error: `进贡必须交最大的牌（${must.rank}）` };
    }
  } else {
    // 还贡：≤10、非王、非级牌；整手无 ≤10 时只允许还最小非级牌（防死锁）。
    if (card.isJoker) return { ok: false, error: '王不能还贡' };
    if (String(card.rank) === String(lv)) return { ok: false, error: '级牌不能还贡' };
    // B5（2026-12-15）：还贡牌必须**严格小于**所收贡牌。旧实现只校验 ≤10，
    // 导致「贡 10 还 10」等违规还贡被接受。given 由 game.js 从 t.given 透传；
    // 缺省时不校验以保持向后兼容（旧调用方只传 5 参）。
    // 2026-12-16 修：统一用 cardValue 量纲比较（王 900/1000、级牌 800、普通牌 2–14）。
    // 旧用 naturalValue（王→0），王作贡牌时 NV(card)>=0 恒真导致还贡永远被拒死锁；
    // 改用 cardValue 后，王作贡牌时任何合法普通还贡牌都更小，约束自然成立；
    // 普通点数贡牌仍保持「严格小于」语义不变。量纲一致，根治混用。
    if (given && cardValue(card, lv) >= cardValue(given, lv)) {
      return { ok: false, error: `还贡的牌必须小于所收贡牌（${rankLabel(given.rank)}）` };
    }
    if (NV(card) > 10) {
      const lvStr = String(lv);
      const legalPool = hand.filter(
        (c) => !c.isJoker && String(c.rank) !== lvStr && NV(c) <= 10
      );
      if (legalPool.length > 0) return { ok: false, error: '还贡的牌不能大于 10' };
      const smallest = hand
        .filter((c) => !c.isJoker && String(c.rank) !== lvStr)
        .sort((a, b) => NV(a) - NV(b))[0];
      if (!smallest || smallest.id !== card.id) {
        return { ok: false, error: '无 ≤10 的牌可还，须还手中最小的非级牌' };
      }
    }
  }
  return { ok: true };
}

/**
 * 任务状态推进（submitTribute 的唯一推进逻辑）。原地修改传入的 task。
 * @returns {{done:boolean}}
 */
export function advanceTributeTask(game, task, seat, card) {
  if (task.kind === 'tribute') {
    task.kind = 'return';
    task.from = task.to;
    task.to = seat;
    task.given = card ?? null; // 刚进贡的牌，供还贡方参考
    return { done: false };
  }
  task.index += 1;
  if (task.index < task.pairs.length) {
    task.kind = 'tribute';
    task.from = task.pairs[task.index][0];
    task.to = task.pairs[task.index][1];
    task.given = null;
    return { done: false };
  }
  game.tributeTask = null;
  game.phase = 'playing'; // PHASE.PLAYING，避免循环依赖 game.js
  game.currentSeat = task.pairs[0][0];
  return { done: true };
}

// ── 内置兜底选牌（规则层默认，无策略） ─────────────────────────────

/** 内置 AI 选牌：进贡最大牌，还贡最小合规牌。 */
export function aiTributeCard(game, seat) {
  const t = game.tributeTask;
  if (!t || t.from !== seat) return null;
  const hand = game.hands[seat] || [];
  return t.kind === 'tribute'
    ? pickTributeCard(hand, game.level)
    : pickReturnCard(hand, game.level);
}

// ── 能力积木：还贡策略（已抽到 capabilities/tribute_strategy.js）────────
// 2026-12-11：策略从本规则模块抽出为独立能力积木（v1/v2 共享、按需插拔）。
// 这里 re-export 保持所有既有调用方（v1/index.js、v2.js、tools/tribute_ab.mjs）import 不变，
// 零行为变化；牌力口径与实现见该模块。
export { chooseReturn, chooseTributeAction } from './capabilities/tribute_strategy.js';

/**
 * 引擎统一贡还决策口（P1-2 彻底上移后的唯一入口）。
 * 两个引擎都调它；差异只在 useStrategy 与开关：
 *   - v2：useStrategy=true（生产现状，保持）
 *   - v1：useStrategy=process.env.GD_V1_TRIBUTE === '1'（默认关，行为零变化）
 * 进贡无选择权：一律返回 null，由调用方走规则强制取最大牌。
 */
export function decideTributeFor(game, seat, useStrategy) {
  if (!game || !game.tributeTask || game.tributeTask.from !== seat) return null;
  if (game.tributeTask.kind !== 'return') return null;
  if (useStrategy) {
    const r = chooseTributeAction(game, seat);
    if (r && r.card) return r;
  }
  return null;
}
