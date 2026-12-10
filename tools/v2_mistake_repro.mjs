#!/usr/bin/env node
// v2 错误复现器：从 style-capture 快照重建「决策前局面」，重跑引擎并标注两类低级错误。
//
//   E1 空放炸弹：出的炸弹无人受制（本轮打出不改变「能否赢」），只是把火力掏空。
//   E2 残局不顶牌：上家（或对手）手牌已极少时，我方有能力顶住却出小牌/直接放行。
//
// 只读：不写 DB、不改全局 env、不跑对局，只对单局面做决策。
// 用法: node tools/v2_mistake_repro.mjs --in data/style-capture-prod-1210.jsonl
//        [--engine v2|v1] [--tier 2] [--top N] [--json OUT]
import { readFileSync, writeFileSync } from 'node:fs';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { identify, canBeat } from '../games/guandan/identify.js';
import { isWild } from '../games/guandan/rules.js';
import { PHASE } from '../games/guandan/game.js';
import { setRng } from '../games/guandan/foundation/rng.js';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const IN = arg('in', 'data/style-capture-prod-1210.jsonl');
const ENGINE = arg('engine', 'v2');
// --tier all：不按 tier 过滤，样本按各自记录的 roomTier/tier 传给引擎（与生产一致）。
// 默认 2 与 v2 生产档位一致。
const TIER_ARG = arg('tier', '2');
const ALL = TIER_ARG === 'all';
const TIER = ALL ? 2 : Number(TIER_ARG);
const TOP = Number(arg('top', 12));
const JSONOUT = arg('json', null);
const TOPTHREAT = Number(arg('topthreat', 3));   // 对手剩 <=N 张进入顶牌区（A/B 待校准）

// ── 牌 id → 牌对象 ─────────────────────────────────────────────────
// **一律用 rules.buildDeck() 建索引**，不手写解析。
// 踩过的坑：首版手写正则，把 id 格式（`${花色}${点数}_${副本}`，rules.js:33）读成
// 「点数在前」，于是 ♣Q_0 变成 rank='♣'/suit='Q'，整手牌成了无结构的怪牌。
// 引擎在那样的手牌上只会出单张，检测器于是恒报「空放炸弹 = 0」——
// 一个解析 bug 伪造出的干净结论，差点被当成「问题不存在」。改用官方牌面做真值，
// 这类错误不可能再发生（未知 id 直接抛错，不会静默降级成垃圾牌）。
import { buildDeck } from '../games/guandan/rules.js';
const DECK_BY_ID = new Map(buildDeck().map((c) => [c.id, c]));
function card(id) {
  const c = DECK_BY_ID.get(id);
  if (!c) throw new Error(`牌 id 不在标准牌面内：${id}`);
  return { ...c };   // 浅拷贝：避免引擎/测试改动共享对象
}
const toCards = (ids) => (ids || []).map(card);

// ── 从快照重建「决策前」game（最小可用面：引擎实际读到的字段）──────────
// 踩过的坑：快照不含 finishRank（game.js:60 是 seat->名次 的**对象**），
// 首版把它当数组缺省，引擎在 beliefPressure 里读 finishRank[s] 得 undefined
// ——filter 不剔除已走完的对手，并不报错；但 finishRank 整体缺失时会在别处抛
// 「Cannot read properties of undefined」，直接吞成 0 命中率，得到**假结论**。
// 正解：已走完的座位由「空手」反推（空手且非当前决策者 ⇒ 已出完）。
function buildGame(rp) {
  const hands = (rp.hands || []).map((h) => (h || []).map(card));
  const seat = rp.seat;
  const finishRank = {};
  let n = 0;
  for (let s = 0; s < 4; s++) {
    if (s !== seat && hands[s] && hands[s].length === 0) finishRank[s] = ++n;
  }
  const lastPlay = rp.lastPlay
    ? { seat: rp.lastPlay.seat ?? rp.lastPlaySeat, cards: toCards(rp.lastPlay.cards), info: rp.lastPlay.info || identify(toCards(rp.lastPlay.cards), rp.level) }
    : null;
  return {
    seed: rp.seed,
    level: rp.level,
    phase: PHASE.PLAYING,
    hands,
    finished: [false, false, false, false],
    finishRank,
    lastPlay,
    lastPlaySeat: rp.lastPlaySeat ?? (lastPlay ? lastPlay.seat : null),
    history: [],
    tributeTask: null,
    // 计分类辅助字段（engine 若有读取则给安全缺省）
    ranks: null,
    teamLevel: null,
    isBombInfo: null,
  };
}

// ── 判定 1：空放炸弹 ───────────────────────────────────────────────
// 定义（保守，可复核）：本轮打出的是炸弹，且
//   (a) 上家牌型不是炸弹（即不是炸弹对轰——那种必须跟），且
//   (b) 我方手牌里存在「能同样压住上家、且不用炸弹」的其它出法。
function checkBombWaste(rp, mv, game, seat) {
  if (!mv || mv.action !== 'play' || !mv.cards?.length) return null;
  const info = identify(mv.cards, game.level);
  if (!info) return null;
  const isBomb = /bomb|bomb5|bomb6|straight_flush|joker_bomb/i.test(info.type) || info.cards?.length >= 4 && /bomb/i.test(info.type);
  if (!isBomb) return null;
  const prev = game.lastPlay?.info || null;
  const prevIsBomb = prev && /bomb/i.test(prev.type);
  if (prevIsBomb) return null;                       // 炸弹对轰，不算空放
  const hand = game.hands[seat];
  const alts = enumeratePlays(hand, game.level, prev)
    .filter((p) => !/bomb/i.test(p.info.type))
    .filter((p) => canBeat(p.info, prev, game.level));
  if (alts.length === 0) return null;                // 只有炸弹能压，合法
  return { kind: 'E1_bomb_waste', played: info.type, cardCount: mv.cards.length, alternatives: alts.length, prevType: prev?.type ?? 'lead' };
}

// ── 判定 2：残局不顶牌 ─────────────────────────────────────────────
// 用户原话：「最后没几张的时候，又不知道顶牌，出小牌让下家过」。
// 这个表述的重心在**领出**：轮到我领，我出个小牌，下家（对手）顺势接走。
// 首版只测「跟牌时能压却 pass」——那是另一个场景，且 v1 的 blockAt 硬规则
// （decision.js:275，带 !isLead）恰好覆盖了跟牌场景，所以测出来恒为 0。
// 那个 0 是**测错了口径**，不是问题不存在。
//
// 正确口径（两种都算，分开记）：
//   E2a 领出不顶：对手临门 + 我领出 + 我出的牌型属"最易被接"（single/pair）
//                且手上存在更难被接的牌型（straight/triple/plate/consecutive_pairs）。
//   E2b 跟牌放过：对手临门 + 上家是**对手** + 我能压却 pass 或出更小。
function checkNoTop(rp, mv, game, seat) {
  const hand = game.hands[seat];
  if (!hand.length) return null;
  const fr = game.finishRank || {};
  // 对手 = 对门队伍之外的两人（座位 +1 / +3）
  const oppSeats = [(seat + 1) % 4, (seat + 3) % 4].filter((s) => !fr[s]);
  const oppRemain = oppSeats.length
    ? Math.min(...oppSeats.map((s) => (game.hands[s] || []).length))
    : 99;
  if (oppRemain > TOPTHREAT) return null;            // 对手还远，谈不上顶牌
  if (!mv || mv.action !== 'play') {
    // 领出不可能 pass；能进到这里是跟牌时 pass
    const prev0 = game.lastPlay?.info || null;
    if (!prev0 || game.lastPlaySeat === (seat + 2) % 4) return null;   // 对门出牌，让牌正常
    const beat = enumeratePlays(hand, game.level, prev0).filter((p) => canBeat(p.info, prev0));
    if (!beat.length) return null;
    return { kind: 'E2_no_top', why: 'follow_pass', oppRemain, cheapestPlayable: beat[0].info.type };
  }

  const info = identify(mv.cards, game.level);
  if (!info) return null;
  const prev = game.lastPlay?.info || null;

  // E2b：跟牌时出更小的
  if (prev) {
    if (game.lastPlaySeat === (seat + 2) % 4) return null;
    if (canBeat(info, prev)) return null;            // 压住了，没问题
    const beat = enumeratePlays(hand, game.level, prev).filter((p) => canBeat(p.info, prev));
    if (!beat.length) return null;
    return { kind: 'E2_no_top', why: 'follow_smaller', oppRemain, played: info.type, cheapestPlayable: beat[0].info.type };
  }

  // E2a：领出【单张】让对手（剩极少牌）顺势接走。
  //
  // 口径收紧过一次，原因：首版把 single 与 pair 都算「易被接」，结果 topguard
  // 选了 pair 去顶牌反而被判成新错误 —— 但「出对子顶」和「出单张送」不是一回事。
  // 用户原话是「出小牌让下家过」，指向的是单张送牌；对子/三张已经是有意顶了。
  // 另外必须排除「这手单张能直接走完」的情形：手牌只剩 1 张时出单张是收尾，
  // 不是送牌。
  if (info.type !== 'single') return null;
  if (hand.length === 1) return null;                // 最后一张，正常收尾
  // 手上另有非炸、非单张的牌型（真的能顶）
  const harder = enumeratePlays(hand, game.level, null)
    .filter((p) => p.info.type !== 'single' && !/bomb/i.test(p.info.type));
  if (!harder.length) return null;
  return { kind: 'E2_lead_weak', why: 'lead_single_weak', oppRemain, played: info.type, harder: harder.length };
}

// ── 主流程：逐样本重跑 ─────────────────────────────────────────────
// 样本过滤：口径必须与重跑时传给引擎的 tier 一致。
// 踩过的坑：首版按 (roomTier ?? tier) === TIER 过滤，把 tier=5/roomTier=2 的 168 条
// 挡在外面，而独立核对脚本按全量 860 条统计 —— 两个口径一混，
// 引擎出的 108 次炸弹全落在被滤掉的批次里，检测器恒报 0，得出「没有空放炸弹」的假结论。
// 正解：过滤只按 engine，tier 原样传给引擎，不在这里改判样本归属。
const rows = readFileSync(IN, 'utf8').trim().split('\n').filter(Boolean)
  .map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((r) => r && r.replay && r.engine === ENGINE && (ALL || (r.roomTier ?? r.tier) === TIER));

let decideFn;
if (ENGINE === 'v2') ({ decide: decideFn } = await import('../games/guandan/engines/v2.js'));
else ({ decide: decideFn } = await import('../games/guandan/engines/v1/index.js'));

const actKey = (mv) => !mv ? 'null'
  : mv.action === 'pass' ? 'pass'
  : 'play:' + (mv.cards || []).map((x) => (typeof x === 'string' ? x : x.id)).sort().join(',');

const stats = { samples: 0, e1: 0, e2: 0, both: 0, err: 0, agreeHuman: 0, types: {} };
const hits = { E1: [], E2: [] };

for (const r of rows) {
  const rp = r.replay;
  const seat = rp.seat;
  if (!(rp.hands?.[seat] || []).length) continue;
  stats.samples++;
  const game = buildGame(rp);
  // 同一起点 RNG，保证可复现（引擎内部会读 rnd）
  let mv = null;
  try {
    setRng(mulberry((rp.seed || 1) + seat * 7919));
    // 生产口径：v2 样本的 tier 恒为 5（roomTier 才是房间档位 2/5，与决策档位无关）。
    // --tier all 时用样本自身 tier，其余用命令行档位。
    mv = decideFn(game, seat, ALL ? (r.tier ?? 5) : TIER, {});
  } catch (e) { stats.err++; continue; }
  const humanKey = r.humanAction === 'pass' ? 'pass'
    : 'play:' + [...(r.humanCards || [])].sort().join(',');
  if (actKey(mv) === humanKey) stats.agreeHuman++;
  // 动作类型分布：常开。它是「牌面解析是否健康」的哨兵 ——
  // 若只出现 single/pass 而没有 pair/triple/bomb，几乎一定是牌 id 解析又坏了
  // （上一版就是靠这组数字才抓出解析方向反了）。
  {
    const _t = mv && mv.action === 'play' && mv.cards?.length
      ? (identify(mv.cards, game.level)?.type || '?')
      : (mv ? mv.action : 'null');
    stats.types[_t] = (stats.types[_t] || 0) + 1;
  }

  const e1 = checkBombWaste(rp, mv, game, seat);
  const e2 = checkNoTop(rp, mv, game, seat);
  if (e1) { stats.e1++; hits.E1.push({ id: r.captureId, engine: r.engine, tier: r.tier, seat, ...e1, hand: (rp.hands[seat] || []).length, mv: actKey(mv) }); }
  if (e2) { stats.e2++; hits.E2.push({ id: r.captureId, engine: r.engine, tier: r.tier, seat, ...e2, hand: (rp.hands[seat] || []).length, mv: actKey(mv), prev: rp.lastPlay?.info?.type ?? 'lead' }); }
  if (e1 && e2) stats.both++;
}

function mulberry(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const out = { engine: ENGINE, tier: TIER, stats, E1: hits.E1.slice(0, TOP), E2: hits.E2.slice(0, TOP) };
console.log(`engine=${ENGINE} tier=${TIER} 样本=${stats.samples}`);
console.log(`E1 空放炸弹       : ${stats.e1}  (${(100 * stats.e1 / Math.max(1, stats.samples)).toFixed(1)}%)`);
console.log(`E2 残局不顶牌     : ${stats.e2}  (${(100 * stats.e2 / Math.max(1, stats.samples)).toFixed(1)}%)`);
console.log(`同时命中两项      : ${stats.both}`);
console.log(`决策异常          : ${stats.err}`);
console.log(`动作类型分布  ${JSON.stringify(stats.types)}`);
console.log(`与真人一致        : ${stats.agreeHuman} (${(100 * stats.agreeHuman / Math.max(1, stats.samples)).toFixed(1)}%)`);
if (hits.E1.length) {
  console.log('\nE1 样例：');
  for (const h of hits.E1.slice(0, TOP)) console.log(`  ${h.id} seat=${h.seat} hand=${h.hand} 出=${h.played}(${h.cardCount}张) 可替=${h.alternatives} prev=${h.prevType}`);
}
if (hits.E2.length) {
  console.log('\nE2 样例：');
  for (const h of hits.E2.slice(0, TOP)) console.log(`  ${h.id} seat=${h.seat} hand=${h.hand} 对手剩=${h.oppRemain} ${h.why} prev=${h.prev} mv=${h.mv}`);
}
if (JSONOUT) { writeFileSync(JSONOUT, JSON.stringify(out, null, 2)); console.log(`\n→ ${JSONOUT}`); }
