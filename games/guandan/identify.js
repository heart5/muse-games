// 掼蛋牌型识别：输入一手牌，返回 { type, rank, cards } 或 null
import { groupByRank, isWild, naturalValue, RANKS } from './rules.js';
import { cardValue } from './evaluation.js';

/**
 * 识别一手牌的牌型
 * @param {Array} cards 出的牌
 * @param {string} level 当前级牌点数
 * @returns {null | {type: string, power: number, bombLevel?: number, label: string}}
 */
export function identify(cards, level) {
  if (!cards || cards.length === 0) return null;
  const n = cards.length;
  const { groups, wilds } = groupByRank(cards, level);
  const wildCount = wilds.length;

  // 四大天王：两张大两王两张小王
  const bigJokers = cards.filter((c) => c.isJoker && c.isBig).length;
  const smallJokers = cards.filter((c) => c.isJoker && !c.isBig).length;
  if (n === 4 && bigJokers === 2 && smallJokers === 2) {
    return { type: 'four_kings', power: 10000, bombLevel: 7, label: '四大天王' };
  }

  // 炸弹判定（同点数 4 张及以上，不含王）
  if (n >= 4 && !cards.some((c) => c.isJoker)) {
    const bomb = detectBomb(groups, wildCount, n, level);
    if (bomb) return bomb;
  }

  // 同花顺（5 张同花色连续）
  if (n === 5) {
    const flush = detectFlushStraight(cards, level);
    if (flush) return flush;
  }

  // 普通牌型
  if (n === 1) {
    const c = cards[0];
    return { type: 'single', power: cardPower(c, level), label: '单张' };
  }

  if (n === 2) {
    const p = detectSameRank(cards, level, 2);
    if (p) return { type: 'pair', power: p.power, label: '对子' };
  }

  if (n === 3) {
    const t = detectSameRank(cards, level, 3);
    if (t) return { type: 'triple', power: t.power, label: '三同张' };
  }

  if (n === 5) {
    // 三带对
    const tp = detectTriplePair(cards, level);
    if (tp) return tp;
    // 顺子
    const st = detectStraight(cards, level);
    if (st) return st;
  }

  // 钢板：3 的倍数且 ≥6 张（2 连=6、3 连=9、4 连=12）
  let plate = null;
  if (n >= 6 && n % 3 === 0) {
    plate = detectPlate(cards, level);
  }

  if (n === 6) {
    const cp = detectConsecutivePairs(cards, level);
    if (cp) {
      // 歧义牌型：6 张「2 连续点数各 2 张 + 2 百搭」既可组成三连对(如 88 99 + 2百搭→778899)，
      // 也可组成钢板(888999)。主牌型仍按惯例判三连对（保持 AI/分析/回放口径不变），
      // 但把钢板作为候选附在 alts 里，由出牌校验结合上一手判断能否压制（见 game.js）。
      if (plate && plate.type !== cp.type) cp.alts = [plate];
      return cp;
    }
  }

  if (plate) return plate;

  return null;
}

function cardPower(c, level) {
  // L0 唯一牌力出口：转调 evaluation.cardValue（1000/900/800 口径逐字不变）
  return cardValue(c, level);
}

// 同点数（对子/三同张），万能牌补齐
// 2026-12-10 规则补正：红心参谋（百搭）不可配大小王。
// 若唯一的自然牌分组是王（两张小王/两张大王），不得用百搭凑三同张；
// 王对本身合法（两张小王/两张大王牌点相同），仅禁止百搭参与。
function detectSameRank(cards, level, size) {
  if (cards.length !== size) return null;
  const { groups, wilds } = groupByRank(cards, level);
  if (groups.size === 0) return null; // 全万能牌，不可以
  if (groups.size > 1) return null;
  const [key, arr] = [...groups.entries()][0];
  if (arr.length + wilds.length !== size) return null;
  if (arr[0].isJoker && wilds.length > 0) return null; // 百搭不可配王
  const sample = arr[0];
  return { power: cardPower(sample, level) };
}

// 炸弹：同点数 4+ 张
// B1（2026-12-15）：同点数炸弹比大小时，级牌炸按级牌大小参赛，不能按自然点数。
//   级牌=9 时旧实现 9 炸 power=9 < K 炸 power=13，导致级牌炸压不过 K 炸，违反掼蛋规则。
//   级牌牌力值沿用 evaluation.js 唯一出口（LEVEL_CARD_VALUE=800），普通炸仍用自然点数。
//   注意：actions.inferLevel 读的是单张 cardValue（p.info.power===800 + cards[0] 的 rank），
//   不是炸弹 info.power，故此改动不影响反推级牌逻辑（见 l0rules.test.js）。
function detectBomb(groups, wildCount, n, level) {
  if (groups.size !== 1) return null;
  const [key, arr] = [...groups.entries()][0];
  if (arr[0].isJoker) return null;
  if (arr.length + wildCount !== n) return null;
  if (n < 4) return null;
  const others = Array.from(groups.values());
  if (others.length > 1) return null;
  // B1：级牌炸用级牌牌力，其余用自然点数；两者均来自 evaluation.js 唯一出口。
  const power = arr[0].rank === level
    ? cardPower(arr[0], level)      // 级牌 → LEVEL_CARD_VALUE
    : RANKS.indexOf(key) + 2;       // 普通牌 → 自然点数
  // 炸弹等级：6 张以上 > 同花顺 > 5 张 > 4 张
  const bombLevel = n >= 6 ? 6 : n === 5 ? 4 : 3;
  return { type: 'bomb', power, bombLevel, size: n, label: `${n}张炸弹` };
}

// 同花顺（5 张同花色连续）
function detectFlushStraight(cards, level) {
  if (cards.some((c) => c.isJoker)) return null;
  const { wilds } = groupByRank(cards, level);
  const sample = cards.filter((c) => !isWild(c, level));
  if (sample.length + wilds.length !== 5) return null;
  if (sample.length === 0) return null;
  const suit = sample[0].suit;
  if (!sample.every((c) => c.suit === suit)) return null;
  const ranks = sample.map(naturalValue);
  if (new Set(ranks).size !== ranks.length) return null; // 同点数重复不算顺子
  if (wilds.length === 0) {
    const r = straightSpan(ranks);
    if (!r.ok) return null;
    return { type: 'bomb', power: r.high, bombLevel: 5, size: 5, label: '同花顺', isFlush: true };
  }
  // 有万能牌：按普通顺子同样的补位逻辑判定
  const uniq = [...new Set(ranks)].sort((a, b) => a - b);
  const lo = Math.min(...uniq);
  let best = 0;
  for (let start = lo - 4; start <= lo; start++) {
    const need = [];
    for (let v = start; v < start + 5; v++) {
      const vv = v === 1 ? 14 : v;
      if (!uniq.includes(vv)) need.push(v);
    }
    if (need.length !== wilds.length) continue;
    if (need.some((v) => v < 1 || v > 14)) continue;
    const high = start + 4;
    if (high > best) best = high;
  }
  if (!best) return null;
  return { type: 'bomb', power: best, bombLevel: 5, size: 5, label: '同花顺', isFlush: true };
}

// 顺子的连续判定。
// 掼蛋顺子范围是 A2345 ~ 10JQKA：2 可以参与，A 可当 1 也可当 14。
// 唯一禁止的是 A 与 2 首尾相连（JQKA2、QKA23 之类不成立）。
// 返回 { ok, high }，high 为顺子的最大自然值（用于比大小）。
function straightSpan(ranks) {
  const uniq = [...new Set(ranks)].sort((a, b) => a - b);
  const check = (arr) => {
    if (arr.length !== 5) return false;
    for (let i = 1; i < arr.length; i++) if (arr[i] !== arr[i - 1] + 1) return false;
    return arr[arr.length - 1] <= 14;
  };
  // A 当 14 用（10JQKA 之类）
  if (check(uniq)) return { ok: true, high: uniq[uniq.length - 1] };
  // A 当 1 用：把 A(14) 换成 1 再试一次（A2345）
  if (uniq.includes(14)) {
    const low = uniq.map((v) => (v === 14 ? 1 : v)).sort((a, b) => a - b);
    if (check(low)) return { ok: true, high: 5 }; // A2345 以 5 为大小
  }
  return { ok: false, high: 0 };
}

// 顺子（正好 5 张，A 可高可低）
function detectStraight(cards, level) {
  if (cards.some((c) => c.isJoker)) return null;
  const { wilds } = groupByRank(cards, level);
  const sample = cards.filter((c) => !isWild(c, level));
  if (sample.length === 0) return null;
  if (sample.length + wilds.length !== 5) return null;
  const ranks = sample.map(naturalValue);
  if (new Set(ranks).size !== ranks.length) return null;

  // 没有万能牌：直接判定
  if (wilds.length === 0) {
    const r = straightSpan(ranks);
    if (!r.ok) return null;
    return { type: 'straight', power: r.high, label: '顺子' };
  }

  // 有万能牌：在候选跨度内补位，逐个起点试
  const uniq = [...new Set(ranks)].sort((a, b) => a - b);
  const lo = Math.min(...uniq);
  const hi = Math.max(...uniq);
  let best = 0;
  for (let start = lo - 4; start <= lo; start++) {
    const need = [];
    for (let v = start; v < start + 5; v++) {
      const vv = v === 1 ? 14 : v;          // A 当 1
      if (!uniq.includes(vv)) need.push(v);
    }
    if (need.length !== wilds.length) continue;
    if (need.some((v) => v < 1 || v > 14)) continue;
    const high = start + 4 === 14 ? 14 : start + 4;
    if (high > best) best = high;
  }
  if (!best) return null;
  return { type: 'straight', power: best, label: '顺子' };
}

// 三带对
// 枚举所有 (三张候选点数, 对子候选点数) 组合，按确定规则选唯一解：
//   1) 三张那组的 power 最大（对玩家最有利）
//   2) power 相同则按自然序点数大者作 tie-break
// 与 Map 插入顺序（牌在输入数组中的首次出现顺序）彻底解耦。
// 2026-12-10 规则补正：对子可以是两张小王或两张大王（牌点相同，合法对子），
// 但不能是大王+小王混搭（牌点不同）；百搭不可配王，故王对不接受百搭补位。
function detectTriplePair(cards, level) {
  const { groups, wilds } = groupByRank(cards, level);
  if (groups.size > 2) return null;
  const entries = [...groups.entries()];
  let best = null; // { power, natural }
  for (const [k, a] of entries) {
    const needA = 3 - a.length;
    if (needA < 0) continue;
    if (a[0].isJoker && needA > 0) continue; // 百搭不可配王凑三张
    for (const [k2, b] of entries) {
      if (k2 === k) continue;
      const needB = 2 - b.length;
      if (needB < 0 || needA + needB !== wilds.length) continue;
      // 王混搭（大王+小王）不是对子，牌点不同 → 拒绝
      if (a[0].isJoker && b[0].isJoker && a[0].isBig !== b[0].isBig) continue;
      if (b[0].isJoker && needB > 0) continue; // 百搭不可配王凑对子
      const power = cardPower(a[0], level);
      const natural = naturalValue(a[0]);
      if (!best || power > best.power || (power === best.power && natural > best.natural)) {
        best = { power, natural };
      }
    }
  }
  if (!best) return null;
  return { type: 'triple_pair', power: best.power, label: '三带对' };
}

// 三连对（正好 3 对，最大 QQ KK AA）
// B3（2026-12-15）：
//   a) 两张百搭可凭空补一组完整对子（44+66+2百搭 → 44 55 66），旧实现只补到现有组；
//   b) 44+55+2百搭应判为三连对(44 55 66)而非钢板，旧实现贪心配对引起歧义；
//   c) 王不得参与连对，旧实现把 joker_小 分组当普通点数。
// 修法：枚举所有连续的 3 点窗口 [v, v+1, v+2]（2..14），检查每个点数能否由
//   「该点数的自然牌（至多 2 张，且不含王）+ 百搭」恰好凑成一对；
//   3 个窗口共用同一份百搭池，总消耗必须正好等于百搭数。取能成立的最高窗口。
function detectConsecutivePairs(cards, level) {
  if (cards.length !== 6) return null;
  if (cards.some((c) => c.isJoker)) return null; // B3c：王不得进连对
  const { groups, wilds } = groupByRank(cards, level);
  const wildCount = wilds.length;
  if (groups.size > 3) return null;
  // 每个自然点数可直接贡献的牌数（0/1/2）；>2 不可能成为连对中的一对
  const natural = new Map();
  for (const [k, arr] of groups) {
    if (arr.length > 2) return null;
    natural.set(RANKS.indexOf(k) + 2, arr.length);
  }
  let best = 0;
  // 起点 v：窗口 v,v+1,v+2；高牌到 AA 为止（v+2 <= 14）
  for (let v = 2; v <= 12; v++) {
    let need = 0;
    let ok = true;
    for (let p = v; p <= v + 2; p++) {
      const have = natural.get(p) || 0;
      const missing = 2 - have;
      if (missing < 0) { ok = false; break; }
      need += missing;
    }
    if (!ok || need !== wildCount) continue;
    // 窗口外的自然牌必须不存在（6 张全部用上：3 对 × 2 = 6）
    const usedSum = [v, v + 1, v + 2].reduce((s, p) => s + (natural.get(p) || 0), 0);
    if (usedSum + wildCount !== 6) continue;
    best = v + 2;
  }
  if (!best) return null;
  return { type: 'consecutive_pairs', power: best, label: '三连对' };
}

// 钢板：连续若干个「三同张」，张数必须是 3 的倍数（2 连=6 张、3 连=9 张…）
// B4（2026-12-15）：王不得进钢板，此前只是「凑不出连续点数」的巧合拒绝，显式拦截。
function detectPlate(cards, level) {
  if (cards.some((c) => c.isJoker)) return null; // B4：显式拒绝 joker
  if (cards.length % 3 !== 0) return null;
  const tiers = cards.length / 3;
  if (tiers < 2) return null;
  const { groups, wilds } = groupByRank(cards, level);
  const entries = [...groups.entries()];
  if (entries.length !== tiers) return null;
  let wl = wilds.length;
  const done = [];
  for (const [k, arr] of entries) {
    let cnt = arr.length;
    if (cnt > 3) return null;
    while (cnt < 3 && wl > 0) { cnt++; wl--; }
    if (cnt !== 3) return null;
    done.push(k);
  }
  if (wl > 0) return null;
  const vals = done.map((k) => RANKS.indexOf(k) + 2).sort((a, b) => a - b);
  for (let i = 1; i < vals.length; i++) {
    if (vals[i] - vals[i - 1] !== 1) return null;
  }
  const high = vals[vals.length - 1];
  if (high > 14) return null;
  return { type: 'plate', power: high, size: cards.length, label: '钢板' };
}

/**
 * 判断 hand 能否压过 prev
 * @returns {boolean}
 */
export function canBeat(hand, prev) {
  if (!prev) return true;
  if (!hand) return false;        // 非法/未识别的手牌永远压不住任何牌
  if (hand.type === 'bomb' && prev.type === 'bomb') {
    if (hand.bombLevel !== prev.bombLevel) return hand.bombLevel > prev.bombLevel;
    // B2（2026-12-15）：同级炸弹**张数优先**——8 张炸 > 7 张炸 > 6 张炸，
    // 张数相同才比点数。旧实现先比 power，导致 6 张 A 炸(power=14) 能压 8 张 3 炸(power=3)。
    // bombLevel=5 同花顺 size 恒为 5、bombLevel=3/4 普通炸按 size 区分，
    // 因此在同 bombLevel 内先比 size 不会破坏「同花顺 > 5 张炸」「6 张炸 > 同花顺」的跨级关系。
    const hs = hand.size || 0;
    const ps = prev.size || 0;
    if (hs !== ps) return hs > ps;
    return hand.power > prev.power;
  }
  if (hand.type === 'four_kings') return true;
  if (hand.type === 'bomb' && prev.type !== 'bomb') return true;
  if (prev.type === 'bomb' || prev.type === 'four_kings') return false;
  if (hand.type !== prev.type) return false;
  return hand.power > prev.power;
}
