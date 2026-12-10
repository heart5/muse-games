// foundation / 客观能力层：出牌枚举、手数估计、记牌辅助
// 从 games/guandan/ai.js 原样迁出（函数体逐字节不变，仅 import 路径调整）。
// 依赖全部为 L0 底座；对决策层（engines/v1）零依赖。
import { identify, canBeat } from '../identify.js';
import { RANKS, isWild, buildDeck } from '../rules.js';
import * as evaluation from '../evaluation.js';

// 牌力评价统一到 L0 共享服务层（仅转调，量纲保持原样：王 17/16、万能牌 15.5、级牌 15）
export function power(c, level) {
  return evaluation.power(c, level);
}

// ── 出牌枚举（补齐全部牌型）─────────────────────────────────
export function enumeratePlays(hand, level, prevInfo) {
  const out = [];
  const push = (cards) => {
    if (!cards || cards.length === 0) return;
    const info = identify(cards, level);
    if (info) out.push({ cards, info });
  };

  const wilds = hand.filter((c) => isWild(c, level));
  const normals = hand.filter((c) => !isWild(c, level));

  // 按点数分组（不含万能牌，万能牌单独补位）
  const byRank = new Map();
  for (const c of normals) {
    const k = c.isJoker ? `J${c.rank}` : c.rank;
    if (!byRank.has(k)) byRank.set(k, []);
    byRank.get(k).push(c);
  }

  // 单张
  for (const c of hand) push([c]);

  // 对子 / 三张 / 炸弹
  for (const [, arr] of byRank) {
    for (const size of [2, 3, 4]) {
      for (let w = 0; w <= wilds.length && arr.length + w >= size; w++) {
        const need = size - Math.min(arr.length, size);
        const useWild = Math.max(0, size - arr.length);
        if (useWild <= wilds.length && arr.length >= 1) {
          const cards = [...arr.slice(0, Math.min(arr.length, size)), ...wilds.slice(0, useWild)];
          if (cards.length === size) push(cards);
        }
        break;
      }
    }
    // 多于 4 张的同点炸弹
    for (let k = 5; k <= arr.length; k++) push(arr.slice(0, k));
  }

  // 顺子（长度 5，A 不可参与 A2345 之外的越界）
  const vals = [...new Set(normals.filter((c) => !c.isJoker).map((c) => RANKS.indexOf(c.rank) + 2))].sort((a, b) => a - b);
  const valToCards = new Map();
  for (const c of normals) {
    if (c.isJoker) continue;
    const v = RANKS.indexOf(c.rank) + 2;
    if (!valToCards.has(v)) valToCards.set(v, []);
    valToCards.get(v).push(c);
  }
  for (let start = 2; start <= 10; start++) {
    const need = [];
    let ok = true;
    for (let v = start; v < start + 5; v++) {
      if (valToCards.has(v)) need.push(valToCards.get(v)[0]);
      else if (wilds.length > 0) ok = ok && true;
      else { ok = false; break; }
    }
    if (!ok) continue;
    const missing = 5 - need.length;
    if (missing > wilds.length) continue;
    push([...need, ...wilds.slice(0, missing)]);
  }

  // 三连对（3 个连续对子）
  for (let start = 2; start <= 12; start++) {
    const picked = [];
    let missing = 0;
    for (let v = start; v < start + 3; v++) {
      const arr = valToCards.get(v) || [];
      if (arr.length >= 2) picked.push(arr[0], arr[1]);
      else if (arr.length === 2) picked.push(arr[0], arr[1]);
      else { missing += 2 - arr.length; picked.push(...arr); }
    }
    if (missing <= wilds.length) {
      push([...picked, ...wilds.slice(0, missing)]);
    }
  }

  // 钢板（2 个连续三张）
  for (let start = 2; start <= 13; start++) {
    const picked = [];
    let missing = 0;
    for (let v = start; v < start + 2; v++) {
      const arr = valToCards.get(v) || [];
      picked.push(...arr.slice(0, Math.min(3, arr.length)));
      if (arr.length < 3) missing += 3 - arr.length;
    }
    if (missing <= wilds.length) {
      push([...picked, ...wilds.slice(0, missing)]);
    }
  }

  // 同花顺（各花色内找连续 5 张）
  const bySuit = new Map();
  for (const c of normals) {
    if (c.isJoker) continue;
    if (!bySuit.has(c.suit)) bySuit.set(c.suit, new Map());
    const v = RANKS.indexOf(c.rank) + 2;
    if (!bySuit.get(c.suit).has(v)) bySuit.get(c.suit).set(v, c);
  }
  for (const [, m] of bySuit) {
    for (let start = 2; start <= 10; start++) {
      const picked = [];
      let missing = 0;
      for (let v = start; v < start + 5; v++) {
        if (m.has(v)) picked.push(m.get(v));
        else missing++;
      }
      if (missing <= wilds.length) push([...picked, ...wilds.slice(0, missing)]);
    }
  }

  // 去重
  const seen = new Set();
  const uniq = [];
  for (const p of out) {
    const key = p.cards.map((c) => c.id).sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    uniq.push(p);
  }

  // 只保留能压过上一手的
  const filtered = prevInfo ? uniq.filter((p) => canBeat(p.info, prevInfo)) : uniq;
  // 炸弹永远可压（同牌型内由 canBeat 判定）
  return filtered;
}

// ── 手数估计：出完这些牌之后，大致还需几手才能走完 ──────────
// 贪心地把剩余牌按「能一次出掉的张数」分组，组数即为手数。
export function estimateHands(remain, level) {
  if (remain.length === 0) return 0;
  let cards = [...remain];
  let hands = 0;
  let guard = 0;

  while (cards.length > 0 && guard++ < 40) {
    const opts = enumeratePlays(cards, level, null);
    if (opts.length === 0) { hands += cards.length; break; }
    // 选能出掉最多张、且牌力最低的一组
    opts.sort((a, b) => {
      if (b.cards.length !== a.cards.length) return b.cards.length - a.cards.length;
      const pa = a.cards.reduce((s, c) => s + power(c, level), 0) / a.cards.length;
      const pb = b.cards.reduce((s, c) => s + power(c, level), 0) / b.cards.length;
      return pa - pb;
    });
    const pick = opts[0];
    const ids = new Set(pick.cards.map((c) => c.id));
    cards = cards.filter((c) => !ids.has(c.id));
    hands++;
  }
  return hands;
}

// ── 记牌：已出过什么，外面还剩哪些大牌 ──────────────────────
// 合法信息：全部 108 张牌 − 已打出的牌 − 自己手上的牌
let DECK_CACHE = null;
export function fullDeck() {
  if (!DECK_CACHE) DECK_CACHE = buildDeck();
  return DECK_CACHE;
}

export function playedIds(game) {
  const gone = new Set();
  for (const h of game.history || []) {
    if (h && h.action === 'play' && Array.isArray(h.cards)) {
      for (const c of h.cards) gone.add(c.id);
    }
  }
  return gone;
}

// 外面（别家手里）还剩多少张「大牌」：级牌、王、A
export function countBigOutside(game, seat, level) {
  const gone = playedIds(game);
  const mine = new Set((game.hands[seat] || []).map((c) => c.id));
  let n = 0;
  for (const c of fullDeck()) {
    if (gone.has(c.id) || mine.has(c.id)) continue;
    if (power(c, level) >= 15) n++;      // 级牌及以上（含王）
  }
  return n;
}

// 外面还剩几张王（用于判断能不能安全出级牌）
export function countJokersOutside(game, seat) {
  const gone = playedIds(game);
  const mine = new Set((game.hands[seat] || []).map((c) => c.id));
  let n = 0;
  for (const c of fullDeck()) {
    if (c.isJoker && !gone.has(c.id) && !mine.has(c.id)) n++;
  }
  return n;
}
