// 掼蛋信念推断：粒子滤波记牌
//
// 学术依据：guandan-rl 把「预测另外三家手牌」作为辅助任务训练，实测 +0.4 级/局；
// 信念质量直接决定残局搜索上限。单机 Node、无 GPU 条件下这是性价比最高的方向。
//
// 设计（与 ai_mcts 的朴素采样最大的区别）：
//   ai_mcts.sampleWorld 每步重采样一次均匀分布 —— 用完就扔，不积累信息。
//   这里给每家有 200 个粒子（=该家一副可能的手牌），用观测到的行为不断筛：
//     · 硬约束：出的牌必须在粒子里；张数要对；已出的牌不能还在手上
//     · 软似然：能压不压 / 拆了牌型 → 权重衰减（×0.3 量级），绝不硬删
//   报告强调软似然必须用权重而不是删除——硬删会让信念偏离真实分布。
//
// 性能约束：每次 update <5ms。粒子用按点数分桶的整数结构，不重扫 108 张牌。

import { buildDeck, isWild } from '../rules.js';
import { identify, canBeat } from '../identify.js';
import * as evaluation from '../evaluation.js';

// ── 常量 ────────────────────────────────────────────────────
const PARTICLES = 200;        // 每家粒子数
const DECAY_STRONG = 0.3;     // 「能压不压」的权重衰减
const DECAY_MILD = 0.6;       // 「拆了牌型」的权重衰减
const MIN_ESS = 0.25;         // 有效粒子数比低于此值才重采样（避免每步都抖动）
const FLOOR_W = 1e-6;         // 权重下限，防止单粒子归零后永远复活不了

// ── 降级可观测 ────────────────────────────────────────────────
// 信念是 L1 辅助信号，任何异常一律降级为中性，绝不打断决策（见 decision.js）。
// 但「静默降级」不可接受：此处暴露进程内计数器，让 STATS/诊断可读 null 率与回退次数。
// 字段：
//   totalSamples  —— makeBeliefWorld 回调被调用的总次数
//   nullSamples   —— 采样返回 null 的次数（信念不可用 → mcts 回退均匀采样）
//   fallbacks     —— mcts.sampleWorld 实际回退均匀采样的次数（含 opts.beliefWorld 缺失）
//   degradedFlags —— belief.degraded 被置位的次数
//   stalePool     —— 粒子张数与真实不符而触发重采样的次数
export const BELIEF_STATS = {
  totalSamples: 0, nullSamples: 0, fallbacks: 0, degradedFlags: 0, stalePool: 0,
};
export function resetBeliefStats() {
  BELIEF_STATS.totalSamples = 0;
  BELIEF_STATS.nullSamples = 0;
  BELIEF_STATS.fallbacks = 0;
  BELIEF_STATS.degradedFlags = 0;
  BELIEF_STATS.stalePool = 0;
}
export function getBeliefNullRate() {
  return BELIEF_STATS.totalSamples > 0
    ? BELIEF_STATS.nullSamples / BELIEF_STATS.totalSamples : 0;
}

// 点数 → 桶下标。0..12 = 2..A，13 = 小王，14 = 大王
const RANK_LIST = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const NB = 15;

function bucketOf(card) {
  if (card.isJoker) return card.isBig ? 14 : 13;
  const i = RANK_LIST.indexOf(card.rank);
  return i < 0 ? 12 : i;
}

// 牌力：转调 L0 共享服务层 evaluation.js（原为手工复制 ai.js 以避循环依赖，
// 现由 evaluation 统一定义，不再手工维护；量纲保持一致：王 17/16、万能牌 15.5、级牌 15）
function power(c, level) {
  return evaluation.power(c, level);
}

// 本地可复现随机源（不污染 ai.js 的 setRng，bench 才能独立控制）
function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── 粒子结构 ─────────────────────────────────────────────────
// 一个粒子 = { cnt: Uint8Array(15), w: number }
//   cnt[b] = 该粒子手上点数桶 b 的张数。用计数而不是牌对象：
//   硬约束只要比较计数，「这张牌在不在」等价于「该桶计数 ≥ 该牌需要的张数」。
//   掼蛋同点数最多 8 张（两副各 4 花色），Uint8 够用。

function emptyCnt() { return new Uint8Array(NB); }

function cntOfCards(cards) {
  const cnt = emptyCnt();
  for (const c of cards) cnt[bucketOf(c)]++;
  return cnt;
}

function totalOf(cnt) {
  let n = 0;
  for (let i = 0; i < NB; i++) n += cnt[i];
  return n;
}

// ── 初始化 ───────────────────────────────────────────────────

/**
 * 创建信念库：4 家各 200 个粒子。
 * 假设每家的剩余张数 = game.hands[seat].length（对局中途创建也一样成立）。
 * @param {object} game
 * @param {number} ownerSeat 自己（该家不建粒子，手牌已知）
 * @param {{seed?:number, particles?:number}} opts
 */
export function createBelief(game, ownerSeat, opts = {}) {
  const n = Math.max(20, Math.min(400, opts.particles ?? PARTICLES));
  const level = game.level;
  const owner = ownerSeat ?? 0;

  // 未知池 = 全副 − 我的手牌 − 已出的牌。同 id 唯一，计数法同样适用。
  const gone = new Set();
  for (const h of game.history || []) {
    if (h && h.action === 'play' && Array.isArray(h.cards)) for (const c of h.cards) gone.add(c.id);
  }
  for (const c of game.hands[owner] || []) gone.add(c.id);
  const pool = buildDeck().filter((c) => !gone.has(c.id));
  const poolCnt = cntOfCards(pool);

  const rng = makeRng(opts.seed ?? ((game.seed ?? 1) * 7919 + owner * 104729 + 17));

  const belief = {
    owner,
    level,
    n,
    rng,
    seats: {},          // seat -> { particles:[], ess }
    poolCnt,            // 当前未知池的理想计数（所有非 owner 家合计）
    steps: 0,
    degraded: false,    // true = 粒子已耗尽/超时，一律返回中性概率
  };

  // 联合初始化：第 k 个粒子的「三家手牌」是同一次无放回切分的三段。
  // 早先的实现给每家各自独立撒 200 个粒子 —— 那是错的：
  // 三份独立抽样合计能把同一点数的牌分配到池里根本没有的张数
  // （如池里只剩 2 张 A，三家粒子可能各含 2 张），
  // 导致开局（剩下 13~27 张）准确率掉到 51%，比随机还差。
  const others = [0, 1, 2, 3].filter((s) => s !== owner);
  const sizes = others.map((s) => (game.hands[s] || []).length);
  for (const s of others) belief.seats[s] = { particles: [], ess: n };
  for (let k = 0; k < n; k++) {
    const parts = splitPool(poolCnt, sizes, rng);
    others.forEach((s, i) => belief.seats[s].particles.push({ cnt: parts[i], w: 1 }));
  }
  return belief;
}

/**
 * 把未知池一次性无放回地切成 len(sizes) 段，各段张数 = sizes[i]。
 * 这是唯一能保证「三家合计恰好用完全部未知牌」的切法。
 * 做法：把池展开成桶下标数组 → Fisher-Yates 洗牌 → 顺序切片。
 * 池最多 108 张，200 次洗牌 <1ms，初始化只做一次，可接受。
 */
function splitPool(poolCnt, sizes, rng) {
  const arr = [];
  for (let i = 0; i < NB; i++) for (let k = 0; k < poolCnt[i]; k++) arr.push(i);
  const poolSize = arr.length;
  for (let i = poolSize - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  const out = [];
  let idx = 0;
  for (const size of sizes) {
    const cnt = emptyCnt();
    const end = Math.min(poolSize, idx + size);
    for (let i = idx; i < end; i++) cnt[arr[i]]++;
    out.push(cnt);
    idx = end;
  }
  return out;
}

/**
 * 无放回地从 poolCnt 里抽 size 张，撒 n 个粒子。
 * 用「洗牌后取前 size 张」的计数等价做法：按桶做超几何抽样。
 */
function sampleParticles(poolCnt, size, n, rng) {
  const out = [];
  for (let k = 0; k < n; k++) out.push({ cnt: hypergeoDraw(poolCnt, size, rng), w: 1 });
  return out;
}

function hypergeoDraw(poolCnt, size, rng) {
  const cnt = emptyCnt();
  let left = 0;
  for (let i = 0; i < NB; i++) left += poolCnt[i];
  let need = Math.min(size, left);
  // 依次决定每桶取几张：等价于从剩余牌里按比例抽
  for (let i = 0; i < NB; i++) {
    if (need <= 0) break;
    const remainInPool = left;
    const want = poolCnt[i];
    if (remainInPool === 0) break;
    // 该桶期望取 need * want / remainInPool；用超几何的逐张近似（快、够用）
    let take = 0;
    const expected = (need * want) / remainInPool;
    take = Math.floor(expected);
    if (rng() < expected - take) take++;
    if (take > want) take = want;
    if (take > need) take = need;
    cnt[i] = take;
    need -= take;
    left -= want;
  }
  // 补齐/截断到精确张数：优先从还有余量的桶补，从已取的桶里削
  if (need > 0) {
    for (let i = 0; i < NB && need > 0; i++) {
      const avail = poolCnt[i] - cnt[i];
      const add = Math.min(avail, need);
      cnt[i] += add; need -= add;
    }
  }
  return cnt;
}

// ── 观测更新 ─────────────────────────────────────────────────

/**
 * 某家出了 action 之后，更新其粒子。
 * @param {object} belief createBelief 的返回值
 * @param {object} game
 * @param {{seat:number, action:'play'|'pass', cards?:Array, info?:object}} lastAction
 * @returns {{observed:boolean, resampled:boolean, ess:number, ms:number}}
 */
export function updateBelief(belief, game, lastAction) {
  const t0 = Date.now();
  const out = { observed: false, resampled: false, ess: 0, ms: 0 };
  if (!belief || belief.degraded) return out;
  if (!lastAction) return out;
  belief.steps++;

  // ═══════════════════════════════════════════════════════════════
  // L1 守恒不变式（本次重构的核心约束）：
  //   每个非 owner 家的每个粒子，其 cnt 总和 == 该家真实剩余手牌张数。
  //
  // 为什么原实现破坏守恒：
  //   · 粒子在 createBelief 时用 splitPool 从「未知池」无放回切分。
  //     未知池 = buildDeck − history 中所有已出牌 − owner 手牌。
  //   · 若座位 X 出了一手牌，这手牌在 X 出牌前**只属于 X 的手牌**，
  //     不在其他家的粒子里（联合切分保证互斥）。
  //   · 原实现却从「最多 3 家其他粒子 + 出牌方粒子」各扣一遍 →
  //     其他家粒子凭空少牌，张数守恒被彻底破坏（实测 92% 座位条目张数错）。
  //
  // 正确做法：
  //   · 出牌方：从自己的粒子里扣掉这手牌（它确实在这些粒子里）——张数随之减少，
  //     正好匹配真实手牌的减少。若某粒子不含这手牌，说明该粒子与观测冲突：
  //     强降权并「 Repair 」张数（移除等量其它牌），保持不变式。
  //   · 其他家：**完全不动它们的粒子计数**。它们手里没有这手牌，
  //     扣除只会凭空减张数。
  //   · owner 出牌：owner 没有粒子；其他家粒子同样不应被扣。
  //   · poolCnt 随出牌减少（这些牌离开未知池），供死粒子兜底重采样用。
  // ═══════════════════════════════════════════════════════════════

  const played = lastAction.action === 'play';
  const need = cntOfCards(lastAction.cards || []);

  // owner 出牌：owner 没有粒子；其他家粒子也不能扣（牌本就不在他们手里），
  // 且 owner 的牌从不在未知池里 → poolCnt 不变。直接返回。
  if (lastAction.seat === belief.owner) {
    out.ms = Date.now() - t0;
    return out;
  }

  const st = belief.seats[lastAction.seat];
  if (!st) return out;

  const level = game.level;
  // prevInfo：优先用动作自带的当时牌面快照，避免用当前 lastPlay 误判 pass
  const prevInfo = lastAction.prevInfo ?? lastAction.infoAtPass ?? null;

  // ① 硬约束：从出牌方自己的粒子里扣掉这手牌（pass 不扣牌，只走软似然）。
  //    若粒子不含足够张数 → 与观测冲突：强降权 + Repair 张数（保持守恒）。
  if (played) {
    for (const p of st.particles) {
      let ok = true;
      for (let i = 0; i < NB; i++) { if (need[i] > p.cnt[i]) { ok = false; break; } }
      if (ok) {
        for (let i = 0; i < NB; i++) p.cnt[i] -= need[i];
      } else {
        // 冲突粒子：降权到下限，同时移除等量牌（从张数最多的桶开始），
        // 确保粒子总张数 == 出牌方真实剩余（守恒不变式）。
        repairCount(p, (lastAction.cards || []).length);
        p.w = FLOOR_W;
      }
    }
  }

  // ①b（修复）：其他家粒子**不动**。它们从未持有这些牌。
  // 原实现在这里对最多 3 家各扣一遍，是守恒破坏的根因。

  // ①c poolCnt 随出牌减少：这些牌离开未知池。
  if (played && need) {
    for (let i = 0; i < NB; i++) belief.poolCnt[i] = Math.max(0, belief.poolCnt[i] - need[i]);
  }

  // ② 软似然：不删粒子，只衰减权重
  for (const p of st.particles) {
    if (p.w <= 0) continue;
    let f = 1;

    if (lastAction.action === 'pass' && prevInfo) {
      // 「能压不压」：粒子里有能压的牌却选择过 → 该粒子不太可能
      if (canBeatInParticle(p, prevInfo, level, belief)) f *= DECAY_STRONG;
      else f *= 1.05;
    } else if (lastAction.action === 'play' && lastAction.info) {
      const info = lastAction.info;
      if (info.type === 'single' && (lastAction.cards || []).length === 1) {
        const b = bucketOf(lastAction.cards[0]);
        if (p.cnt[b] >= 1) f *= 0.85;
        if (p.cnt[b] >= 2) f *= 0.85;
      }
      if (info.type === 'pair') {
        const b = bucketOf(lastAction.cards[0]);
        if (p.cnt[b] >= 2) f *= 0.8;
      }
    }
    p.w = Math.max(FLOOR_W, p.w * f);
  }

  // ③ 有效粒子数：权重极端偏斜时才重采样（避免每步抖动引入噪声）
  const ess = effectiveSampleSize(st.particles);
  out.ess = ess;
  out.observed = true;

  if (ess < st.particles.length * MIN_ESS) {
    systematicResample(st, belief.rng);
    out.resampled = true;
  }

  // ④ 死粒子兜底：全部归零说明硬约束互相矛盾（例如进贡换牌），重置为均匀。
  //    修复：不再 `+ cardsLeftOf(lastAction)`——扣牌后粒子张数已等于真实剩余，
  //    再加回等于重复计数（原 bug 之一）。
  if (st.particles.every((p) => p.w <= FLOOR_W)) {
    const size = totalOf(st.particles[0].cnt);
    const fresh = sampleParticles(belief.poolCnt, Math.max(0, size), st.particles.length, belief.rng);
    st.particles = fresh;
    out.resampled = true;
    BELIEF_STATS.stalePool++;
  }

  // ⑤ 收尾自检：任何粒子张数与真实不符（理论上不应发生），强制 Repair。
  //    这是守恒不变式的最后一道防线——宁可牺牲具体牌面，也要守住张数。
  const realLeft = (game.hands[lastAction.seat] || []).length;
  for (const p of st.particles) {
    const n = totalOf(p.cnt);
    if (n !== realLeft) { repairCountTo(p, realLeft); BELIEF_STATS.stalePool++; }
  }

  out.ms = Date.now() - t0;
  return out;
}

/**
 * 从粒子中移除 k 张牌（从张数最多的桶开始），用于冲突粒子的张数修复。
 * 不检查牌是否「该被移除」——冲突粒子已被降权，具体牌面无关紧要。
 */
function repairCount(p, k) {
  while (k > 0) {
    let best = -1, bestN = 0;
    for (let i = 0; i < NB; i++) if (p.cnt[i] > bestN) { bestN = p.cnt[i]; best = i; }
    if (best < 0) break;
    p.cnt[best]--; k--;
  }
}

/** 把粒子总张数调整到 target：多则移除，少则从空桶补（保留池外牌的近似）。 */
function repairCountTo(p, target) {
  let n = totalOf(p.cnt);
  while (n > target) {
    let best = -1, bestN = 0;
    for (let i = 0; i < NB; i++) if (p.cnt[i] > bestN) { bestN = p.cnt[i]; best = i; }
    if (best < 0) break;
    p.cnt[best]--; n--;
  }
  while (n < target) {
    let min = 0;
    for (let i = 0; i < NB; i++) if (p.cnt[i] < p.cnt[min]) min = i;
    p.cnt[min]++; n++;
  }
}

function effectiveSampleSize(particles) {
  let s = 0, s2 = 0;
  for (const p of particles) { s += p.w; s2 += p.w * p.w; }
  return s2 > 0 ? (s * s) / s2 : 0;
}

// 系统重采样：按权重累积，一次随机数分 n 份取
function systematicResample(st, rng) {
  const ps = st.particles;
  const n = ps.length;
  const total = ps.reduce((a, p) => a + p.w, 0);
  if (!(total > 0)) return;
  const step = total / n;
  let pos = rng() * step;
  let idx = 0;
  let acc = ps[0].w;
  const next = [];
  for (let i = 0; i < n; i++) {
    while (pos > acc && idx < n - 1) { idx++; acc += ps[idx].w; }
    next.push({ cnt: ps[idx].cnt.slice(), w: 1 });
    pos += step;
  }
  st.particles = next;
}

/**
 * 某粒子手上是否存在能压住 prevInfo 的一套牌（只判断最便宜的可行组合）
 * 这是「能压不压」软似然的判据，允许不精确：宁可少判几次，也不要误判
 */
function canBeatInParticle(p, prevInfo, level, belief) {
  // 快路径：只按张数判断，不构造牌对象
  const t = prevInfo.type;
  if (t === 'single') {
    // 有任意一张更大的牌即可（含级牌/王）
    for (let b = NB - 1; b >= 0; b--) {
      if (p.cnt[b] > 0 && bucketPower(b, level) > prevInfo.power) return true;
    }
    // 万能牌（红桃级牌）：桶 = 级牌桶，已由上面覆盖
    return false;
  }
  if (t === 'pair' || t === 'triple') {
    const need = t === 'pair' ? 2 : 3;
    for (let b = NB - 1; b >= 0; b--) {
      if (p.cnt[b] >= need && bucketPower(b, level) > prevInfo.power) return true;
    }
    return false;
  }
  // 其它牌型（顺子、钢板、三连对）和炸弹：构造一次真牌判断，但仅在粒子很少撞上时
  // 用「该点数还有余量」做粗判：任意 4 张同点 = 炸弹
  for (let b = 0; b < NB - 1; b++) {     // 王不算炸弹
    if (p.cnt[b] >= 4) return true;
  }
  if (prevInfo.type === 'bomb' || prevInfo.type === 'four_kings') return false;
  // 同型大牌：用 ai.js 的枚举太贵，这里只看「张数够 + 有更高点数」
  const size = prevInfo.size || prevInfo.length || 0;
  if (size > 0) {
    let haveCards = 0;
    for (let b = 0; b < NB; b++) haveCards += p.cnt[b];
    if (haveCards >= size) {
      for (let b = NB - 1; b >= 0; b--) {
        if (p.cnt[b] > 0 && bucketPower(b, level) > prevInfo.power) return true;
      }
    }
  }
  return false;
}

// 桶下标 → 牌力：转调 L0 共享服务层。原实现与 evaluation.power 同口径（无 15.5 档，
// 因粒子桶不区分红桃级牌），用最小牌对象转调，数值逐字不变。
function bucketPower(b, level) {
  if (b === 14) return evaluation.power({ isJoker: true, isBig: true }, level);
  if (b === 13) return evaluation.power({ isJoker: true, isBig: false }, level);
  const rank = RANK_LIST[b];
  return evaluation.power({ isJoker: false, rank, suit: '' }, level);
}

// ── 查询接口 ─────────────────────────────────────────────────

/**
 * seat 家能压住 cards 的概率（0~1）
 * @param {object} belief
 * @param {number} seat
 * @param {Array} cards 待出的牌
 * @param {string} level
 * @returns {number} 0~1；信念降级时返回中性 0.5
 */
export function probOpponentCanBeat(belief, seat, cards, level) {
  if (!belief || belief.degraded) return 0.5;
  const st = belief.seats[seat];
  if (!st || !st.particles.length) return 0.5;
  let info;
  try { info = identify(cards, level || belief.level); } catch { return 0.5; }
  if (!info) return 0.5;

  let hit = 0, tot = 0;
  for (const p of st.particles) {
    if (p.w <= 0) continue;
    tot += p.w;
    if (canBeatInParticle(p, info, level || belief.level, belief)) hit += p.w;
  }
  if (tot <= 0) return 0.5;
  return hit / tot;
}

/**
 * seat 家有炸弹的概率（0~1）
 * 炸弹判据：任一非王点数 ≥4 张，或四王齐（两副 = 4 张王）
 */
export function likelyHasBomb(belief, seat) {
  if (!belief || belief.degraded) return 0.5;
  const st = belief.seats[seat];
  if (!st || !st.particles.length) return 0.5;
  let hit = 0, tot = 0;
  for (const p of st.particles) {
    if (p.w <= 0) continue;
    tot += p.w;
    let bomb = false;
    for (let b = 0; b < 13; b++) if (p.cnt[b] >= 4) { bomb = true; break; }
    if (!bomb) {
      const kings = p.cnt[13] + p.cnt[14];
      if (kings >= 4) bomb = true;
    }
    if (bomb) hit += p.w;
  }
  return tot > 0 ? hit / tot : 0.5;
}

/**
 * 诊断用：返回各家的剩余张数估计与日志
 */
export function beliefSummary(belief) {
  const out = { owner: belief?.owner, degraded: !!belief?.degraded, steps: belief?.steps, seats: {} };
  if (!belief) return out;
  for (const [s, st] of Object.entries(belief.seats)) {
    out.seats[s] = {
      n: st.particles.length,
      ess: Math.round(effectiveSampleSize(st.particles) * 10) / 10,
      cards: totalOf(st.particles[0]?.cnt || emptyCnt()),
    };
  }
  return out;
}

// ── 供 MCTS 使用的世界采样 ────────────────────────────────────

/**
 * 从信念粒子库抽一个具体世界（{hands:{seat:[card,...]}, sizes:{...}}），
 * 形状与 ai_mcts.sampleWorld 完全一致，可直接喂给 forkWorld。
 *
 * 做法：按权重抽一个粒子下标，再用该粒子的桶计数从未知池里**无放回**地
 * 具体分配牌。同一点的牌在多副牌里是可互换的，所以按桶分足够。
 *
 * @param {object} belief
 * @param {function} poolFn  () => 当前未知池牌数组（含 id，来自 ai_mcts.unknownPool）
 * @param {number} seat      自己的座位（不参与分配）
 * @returns {null|{hands:Object, sizes:Object}} null = 信念不可用，调用方回退均匀采样
 */
export function sampleWorldFromBelief(belief, poolFn, seat) {
  // 可观测：每次进入采样都计数；任何 null 返回都算一次降级（由 makeBeliefWorld 包装统一计）。
  if (!belief || belief.degraded) return null;
  const others = Object.keys(belief.seats).map(Number).filter((s) => s !== seat);
  if (!others.length) return null;
  // 每家当前粒子数必须对齐；不一致说明信念与局面脱节，回退
  for (const s of others) {
    const st = belief.seats[s];
    if (!st || !st.particles.length) return null;
  }

  const rng = belief.rng;
  // ① 先为每家按权重抽一个粒子。注意必须【全部抽完再分配牌】：
  //    早先实现边抽边分配，导致第一家把池里的牌拿走后，后几家拿不到足够的牌
  //    （实测出现「座位3 采样 15 张 vs 实际 27 张」）。
  const chosen = {};
  const want = {};
  for (const s of others) {
    const ps = belief.seats[s].particles;
    let total = 0;
    for (const p of ps) total += p.w;
    if (!(total > 0)) return null;
    let r = rng() * total;
    let idx = ps.length - 1;
    for (let i = 0; i < ps.length; i++) {
      r -= ps[i].w;
      if (r <= 0) { idx = i; break; }
    }
    chosen[s] = ps[idx].cnt;
    want[s] = totalOf(ps[idx].cnt);
  }

  // ② 逐家从剩余池里取牌。顺序：按「粒子确定性高」的家先取（ESS 高 = 信息多），
  //    这样信息多的家拿到最贴合信念的牌，信息少的家留给补位。
  //    注意：各家粒子是**独立**筛选的，合起来按桶统计可能超额
  //    （实测 bucket0 需求 11 张而池里只有 8 张）——这是粒子独立性的固有后果。
  //    所以不能一次算总量，必须逐家扣减。
  const pool = poolFn();
  const byBucket = new Map();
  for (const c of pool) {
    const b = bucketOf(c);
    if (!byBucket.has(b)) byBucket.set(b, []);
    byBucket.get(b).push(c);
  }

  const order = others.slice().sort((a, b) => {
    const ea = effectiveSampleSize(belief.seats[a].particles);
    const eb = effectiveSampleSize(belief.seats[b].particles);
    return eb - ea;
  });

  const hands = {};
  const sizes = {};
  for (const s of order) {
    const cnt = chosen[s];
    const need = want[s];
    const got = [];
    // 先按粒子计数精确取
    for (let b = 0; b < NB; b++) {
      const arr = byBucket.get(b) || [];
      const take = Math.min(cnt[b], arr.length);
      for (let i = 0; i < take; i++) got.push(arr.pop());
    }
    // 池被前面的家拿空了怎么办：只能用「已分配给别家」的牌反补，会破坏一致性。
    // 这里选择补足张数优先——张数错了 forkWorld 会算错胜负，比信念略偏更糟。
    // 反补从剩余池里任意取；仍不够则整个世界作废（交给均匀采样）。
    if (got.length < need) {
      for (let b = 0; b < NB && got.length < need; b++) {
        const arr = byBucket.get(b) || [];
        while (arr.length && got.length < need) got.push(arr.pop());
      }
    }
    if (got.length !== need) return null;
    hands[s] = got;
    sizes[s] = need;
  }
  return { hands, sizes };
}

/**
 * 给 ai_mcts 用的 beliefWorld 回调工厂。
 * 用法：decideMCTS(game, seat, { beliefWorld: makeBeliefWorld(belief, game, seat) })
 */
export function makeBeliefWorld(belief, game, seat) {
  if (!belief || belief.degraded) return null;
  // 延迟取池：同一决策内多次采样共用一份池（池在决策期间不变）
  let cachedPool = null;
  const poolFn = () => {
    if (cachedPool) return cachedPool;
    const gone = new Set();
    for (const h of game.history || []) {
      if (h && h.action === 'play' && Array.isArray(h.cards)) for (const c of h.cards) gone.add(c.id);
    }
    const mine = new Set((game.hands[seat] || []).map((c) => c.id));
    cachedPool = buildDeck().filter((c) => !gone.has(c.id) && !mine.has(c.id));
    return cachedPool;
  };
  // 可观测包装：每次采样计入 totalSamples，null 计入 nullSamples（降级率可读取）。
  return () => {
    BELIEF_STATS.totalSamples++;
    const w = sampleWorldFromBelief(belief, poolFn, seat);
    if (!w) BELIEF_STATS.nullSamples++;
    return w;
  };
}
