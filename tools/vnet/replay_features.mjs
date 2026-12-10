// 强化特征 v2：从 JSONL 每行的「合法可见信息」构造局面视图，算出牌力结构特征。
//
// 数据行里有：hand / prevPlay / lastPlaySeat / 三家张数 / played / level / seat。
// 这足够重建「我看到的局面」：全副 108 张 − played − 我的手牌 = 外面还剩什么。
// 不需要重放决策过程，也不读取任何对手手牌。
//
// 注意 prevPlay 只有 {type, power, size}：用 size 建一个等长哑元牌组交给 identify，
// 不合法时退化为直接用 prevPlay.power 做阈值判定。

import { identify } from '../../games/guandan/identify.js';
import { estimateHands, enumeratePlays } from '../../games/guandan/foundation/enumeration.js';
import { isWild, buildDeck } from '../../games/guandan/rules.js';
import { powerOf } from '../../games/guandan/evaluation.js';

const DECK = buildDeck();
// 枚举预算是为「MCTS 叶子推理」定的：叶子局面手牌少，必须每叶 <0.5ms。
// 手牌超过预算时跳过昂贵特征（记 0），由粗特征承担。
// 实测量级：手牌 ≤12 时 enumeratePlays + 每个候选 estimateHands 可达 1.7ms，MCTS 叶子付不起；
// 预算 8 张以下才枚举，其余用 estimateHands 手数（廉价）承担。
const LEAD_BUDGET = Number(process.env.VN_LEAD_BUDGET || 6);
const FOLLOW_BUDGET = Number(process.env.VN_FOLLOW_BUDGET || 6);
const BOMB_TYPES = new Set(['bomb', 'four_kings']);
export const isBomb = (info) => !!info && (info.bombLevel >= 5 || BOMB_TYPES.has(info.type));

export const ORDER = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

export function basePower(rank, level) {
  // 转调 L0 唯一牌力出口 evaluation.powerOf（rank 字符串入口，17/16/15 口径逐字不变）
  return powerOf(rank, level);
}
const groupKey = (c) => (c.isJoker ? `J${c.rank}` : c.rank);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const norm = (v, d) => clamp(v / d, 0, 1);

export function parseCardId(id) {
  if (id.startsWith('joker_')) {
    const big = id.startsWith('joker_big');
    return { id, rank: big ? '大' : '小', suit: '王', isJoker: true, isBig: big };
  }
  const m = /^([♠♥♣♦])(.+)_(\d+)$/.exec(id);
  if (m) return { id, rank: m[2], suit: m[1], isJoker: false, isBig: false };
  return { id, rank: undefined, suit: undefined, isJoker: false, isBig: false };
}

// 全副各点数张数（用于算「外面还剩多少」）
const DECK_COUNT = new Map();
for (const c of DECK) {
  const k = groupKey(c);
  DECK_COUNT.set(k, (DECK_COUNT.get(k) || 0) + 1);
}

/** 从一行记录重建局面视图 */
export function viewFromRow(row) {
  const seat = row.seat;
  const partner = (seat + 2) % 4;
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const hand = (row.hand || []).map(parseCardId);
  const level = row.level;

  // 外面还剩的牌：全副 − 已出 − 我的手牌
  const played = new Set(row.played || []);
  const outside = new Map();
  for (const c of DECK) {
    if (played.has(c.id)) continue;
    const k = groupKey(c);
    outside.set(k, (outside.get(k) || 0) + 1);
  }
  for (const c of hand) {
    const k = groupKey(c);
    outside.set(k, (outside.get(k) || 0) - 1);
  }

  // 哑元手牌：只用来让 estimateHands / enumeratePlays 拿到正确张数
  const dummy = (cnt) => new Array(cnt).fill(null);

  const lp = row.prevPlay;
  const lastPlaySeat = row.lastPlaySeat;
  const lead = !lp || lastPlaySeat === seat;
  // 上一手牌的「张数」：数据里 info.size 有记录；没有就用单张兜底
  const prevSize = lp ? (lp.size ?? 1) : 0;

  const view = {
    level,
    hands: {
      [seat]: hand,
      [partner]: dummy(row.partner ?? 0),
      [opps[0]]: dummy(row.opponents?.[0] ?? 0),
      [opps[1]]: dummy(row.opponents?.[1] ?? 0),
    },
    lastPlay: lead ? null : { seat: lastPlaySeat, cards: dummy(prevSize), info: lp },
    lastPlaySeat: lead ? null : lastPlaySeat,
  };
  return { view, outside, seat, partner, opps, lead, prevSize, hand, level };
}

/**
 * 单座位特征。返回普通对象，键名 = 特征名（顺序由调用方统一）。
 */
export function seatFeatures(row) {
  const { view, outside, seat, partner, opps, lead, prevSize, hand, level } = viewFromRow(row);
  const f = {};
  const n = hand.length;
  const handP = (view.hands[partner] || []).length;
  const opp0 = (view.hands[opps[0]] || []).length;
  const opp1 = (view.hands[opps[1]] || []).length;
  const oppMax = Math.max(opp0, opp1);
  const oppMin = Math.min(opp0, opp1);

  // ── 局面级 ──
  f.handCount = norm(n, 27);
  f.partnerCards = norm(handP, 27);
  f.oppMinCards = norm(oppMin, 27);
  f.oppMaxCards = norm(oppMax, 27);
  f.handAdv = clamp((oppMax - n) / 27, -1, 1);
  f.partnerAdv = clamp((oppMin - handP) / 27, -1, 1);
  f.progress = norm((row.played || []).length, 108);
  f.myProgress = norm(27 - n, 27);

  // ── 手牌结构（与 AI 决策同口径）──
  const ht = n ? estimateHands(hand, level) : 0;
  f.handsToEmpty = norm(ht, 10);
  // 用「手数」而不是「张数」比：我离走完还差几手 vs 对手领先者
  f.handsGap = clamp((ht - estimateHandsDummyCount(oppMin, level)) / 10, -1, 1);

  // 领出候选（v3：预算内只枚举一次，同时算最大张数与「最佳领出后的手数」）
  let leadMaxCards = 0, leadCount = 0, bestLeadHands = 0;
  if (n && n <= LEAD_BUDGET) {
    const opts = enumeratePlays(hand, level, null);
    leadCount = opts.length;
    const nb = opts.filter((o) => !isBomb(o.info));
    for (const o of (nb.length ? nb : opts)) {
      if (o.cards.length > leadMaxCards) leadMaxCards = o.cards.length;
    }
    let best = 99;
    const restMemo = new Map();
    for (const o of (nb.length ? nb : opts)) {
      const ids = new Set(o.cards.map((c) => c.id));
      const rest = hand.filter((c) => !ids.has(c.id));
      const hLeft = 1 + estimateHands(rest, level);
      if (hLeft < best) best = hLeft;
    }
    bestLeadHands = best;
  }
  f.leadMaxCards = norm(leadMaxCards, 6);
  f.leadOptions = norm(leadCount, 24);
  f.bestLeadHands = norm(bestLeadHands || ht, 10);

  // ── 炸弹 / 控制张 ──
  const groups = new Map();
  let wilds = 0, bigJ = 0, smallJ = 0;
  for (const c of hand) {
    if (isWild(c, level)) { wilds++; continue; }
    if (c.isJoker) { if (c.isBig) bigJ++; else smallJ++; continue; }
    if (!groups.has(c.rank)) groups.set(c.rank, 0);
    groups.set(c.rank, groups.get(c.rank) + 1);
  }
  let bombs = 0, fourKinds = 0, bombTop = 0;
  for (const [r, cnt] of groups) {
    if (cnt + wilds >= 4) { bombs++; bombTop = Math.max(bombTop, basePower(r, level)); }
    if (cnt === 4) fourKinds++;
  }
  if (bigJ >= 2 && smallJ >= 2) bombs++;
  f.bombs = norm(bombs, 3);
  f.fourKinds = norm(fourKinds, 2);
  f.bombTop = bombTop ? norm(bombTop - 2, 12) : 0;

  let aces = 0, kings = 0, lvCards = 0;
  for (const [r, cnt] of groups) {
    if (r === level) lvCards += cnt;
    else if (r === 'A') aces += cnt;
    else if (r === 'K') kings += cnt;
  }
  const jokers = bigJ + smallJ;
  f.aces = norm(aces, 4);
  f.kings = norm(kings, 4);
  f.levelCards = norm(lvCards + wilds, 4);
  f.jokers = norm(jokers, 4);
  f.controlCards = norm(jokers + lvCards + aces + wilds, 8);

  // 外面还剩的大控制张（人人可见的信息）
  let outsideHigh = 0, outsideTop = 0;
  for (const [k, cnt] of outside) {
    if (cnt <= 0) continue;
    const p = basePower(k, level);
    if (p >= 14) outsideHigh += cnt;
    if (p >= 15) outsideTop += cnt;
  }
  f.outsideHigh = norm(outsideHigh, 16);
  f.outsideTop = norm(outsideTop, 6);
  f.topShare = clamp((jokers + lvCards - outsideTop) / 6, -1, 1);

  // ── 上一手 ──
  if (lead) {
    f.isLead = 1;
    f.prevPower = 0; f.prevSize = 0; f.prevIsBomb = 0; f.prevIsPartner = 0;
    f.canBeat = 1; f.beatCost = 0; f.beatNeedBomb = 0;
    f.followMaxCards = 0; f.followOptions = 0;
  } else {
    const lp = row.prevPlay;
    const beatable = (() => {
      // 用「同型最便宜」判断能不能压：委托 enumeratePlays，失败时用 power 阈值兜底
      if (n > FOLLOW_BUDGET) return null;
      try {
        return enumeratePlays(hand, level, lp);
      } catch {
        return null;
      }
    })();
    f.isLead = 0;
    f.prevPower = norm(lp.power || 0, 15);
    f.prevSize = norm(prevSize, 6);
    f.prevIsBomb = isBomb(lp) ? 1 : 0;
    f.prevIsPartner = row.lastPlaySeat === partner ? 1 : 0;
    if (beatable) {
      let cheapPlain = Infinity, maxCards = 0, hasBomb = false;
      for (const o of beatable) {
        if (isBomb(o.info)) { hasBomb = true; continue; }
        cheapPlain = Math.min(cheapPlain, o.info.power || 0);
        if (o.cards.length > maxCards) maxCards = o.cards.length;
      }
      f.canBeat = beatable.length ? 1 : 0;
      f.beatCost = cheapPlain === Infinity ? 1 : norm(cheapPlain - 2, 13);
      f.beatNeedBomb = (beatable.length && cheapPlain === Infinity) ? 1 : 0;
      f.followMaxCards = norm(maxCards, 6);
      f.followOptions = norm(beatable.length, 16);
    } else {
      // 便宜兜底：按牌力比大小猜能不能压（不枚举）
      let higher = 0;
      for (const c of hand) if (basePower(c.rank, level) > (lp.power || 0)) higher++;
      f.canBeat = higher > 0 ? 1 : 0;
      f.beatCost = norm((lp.power || 0) / 15, 1);
      f.beatNeedBomb = 0;
      f.followMaxCards = 0;
      f.followOptions = norm(higher, 16);
    }
  }
  return f;
}

// 对手残手数：对手的具体牌未知，用「张数 / 平均每手张数」粗略代理
function estimateHandsDummyCount(cnt, level) {
  const avg = level === '2' ? 2.0 : 2.0;
  return Math.ceil(cnt / avg);
}
