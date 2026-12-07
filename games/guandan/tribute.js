// L0 共享贡还基础设施（P1 阶段 2：贡还彻底上移，2026-12-07）。
//
// 本模块是贡还环节的**唯一逻辑来源**：规则校验、进贡强制选牌、还贡兜底选牌、
// 还贡知识策略、任务状态推进全部在此。game.js 只保留状态容器与流程调度，
// v1/v2 引擎、线上 ws.js、离线工具一律经 engines/index.js 的 decideTribute 转调。
//
// 设计约束（治理 §二 P-2 / 铁律 12/14）：
//   - 纯函数，不读时钟、不写全局状态、不碰 RNG（除 advanceTributeTask 显式改传入的 task 对象）；
//   - 牌力口径只用 rules.js 的 naturalValue / cardValue / RANKS，不内联牌力字面量；
//   - 返回 { card, reason } 便于复盘与轨迹记录。
//
// 历史资产：还贡三原则/双模式策略原属 engines/v2/trib.js（2026-12-03），
// 2026-12-07 上移为 L0；v2/trib.js 保留为转调 shim（证据链，不删）。
import { naturalValue, cardValue, RANKS } from './rules.js';

const NV = (c) => naturalValue(c); // 2→2 ... A→14，小王 20 大王 21

// ── 通用工具（纯函数） ──────────────────────────────────────────────
const isJoker = (c) => !!c.isJoker;
const isLevel = (c, level) => !c.isJoker && String(c.rank) === String(level);
// 顺子命门：3/4/5（排除王与级牌）
const isLadder = (c, level) => !c.isJoker && String(c.rank) !== String(level)
  && NV(c) >= 3 && NV(c) <= 5;

function suitRich(hand, c) {
  return hand.filter((x) => x.suit === c.suit && !x.isJoker).length >= 3;
}

function rankCount(hand, c, level) {
  return hand.filter((x) => x.rank === c.rank && !x.isJoker && !isLevel(x, level)).length;
}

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
 * @returns {{ok:boolean, error?:string}}
 */
export function validateTribute(game, seat, card, kind, hand) {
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

// ── 知识策略：还贡三原则/双模式 ────────────────────────────────────

/** 还贡选牌。toSeat 是受牌方座位，同队→投桃报李，对手→拆桥断后。 */
export function chooseReturn(game, seat, toSeat) {
  const hand = game.hands[seat] || [];
  const level = game.level;
  const isPartner = (seat + toSeat) % 2 === 0; // 0/2 或 1/3 同队
  const pool = hand.filter((c) => !isJoker(c) && !isLevel(c, level) && NV(c) <= 10);
  const fallback = hand
    .filter((c) => !isJoker(c) && !isLevel(c, level))
    .sort((a, b) => NV(a) - NV(b))[0]
    || hand.slice().sort((a, b) => NV(a) - NV(b))[0];
  const final = pool.length ? pool : (fallback ? [fallback] : []);
  if (!final.length) return null;

  const scored = final.map((c) => {
    const n = rankCount(hand, c, level);
    const v = RANKS.indexOf(String(c.rank));
    let score;
    if (isPartner) {
      // 投桃报李：还小 → 命门 5/7/10 → 富余散单
      score = -NV(c);
      if (isLadder(c, level)) score += 6;
      if (v === 3 || v === 5 || v === 8) score += 4; // 5 / 7 / 10
      if (n >= 2) score -= 5;                        // 不拆自己结构
      if (n === 1 && suitRich(hand, c)) score += 2;
    } else {
      // 拆桥断后：中位偏大 8/9，绝不送命门、不拆结构
      score = NV(c);
      if (isLadder(c, level)) score -= 8;
      if (v === 6 || v === 7) score += 4;            // 8 / 9
      if (v === 8 || v === 9) score += 2;            // 10 / J
      if (n >= 2) score -= 6;                        // 拆三不拆对
      if (n === 1 && suitRich(hand, c)) score += 1;
    }
    return { card: c, score };
  });

  scored.sort((a, b) => b.score - a.score);
  const pick = scored[0];
  const isFallback = !pool.length;
  const reason = isFallback
    ? '兜底：整手无 ≤10 牌，还最小非级牌'
    : (isPartner
      ? (isLadder(pick.card, level) ? '投桃报李：还顺子命门帮队友成顺' : '投桃报李：还小牌/富余散单')
      : '拆桥断后：还中位偏大、不送命门不拆结构');
  return { card: pick.card, reason };
}

/** 策略入口：进贡无选择权（返回 null），只有还贡走知识层。 */
export function chooseTributeAction(game, seat) {
  const t = game.tributeTask;
  if (!t || t.from !== seat) return null;
  if (t.kind === 'tribute') return null; // 进贡由 game.js 强制取最大牌
  return chooseReturn(game, seat, t.to);
}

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
