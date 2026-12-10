// P1 第一阶段：候选条件化排序器 —— 数据挖掘 + 标签（不碰生产代码）
//
// 从 data/selfplay_t5.jsonl（122MB）流式抽 N 个决策点，
// 对每个候选强制出牌、其余 tier3 打到底，用真实名次做 label。
// 输出 data/pairs_t5.jsonl，供 tools/learn_pairs.mjs 做可学习性检查。
//
// 用法:
//   node tools/mine_pairs.mjs [N] [LABEL_MODE]
//     N 默认 4000；LABEL_MODE = replay（默认）| proxy
//   例: node tools/mine_pairs.mjs 4000
//       node tools/mine_pairs.mjs 4000 proxy
//
// 内存约束：绝不整份读入——用 readline 流式 + 蓄水池抽样（O(N) 内存）。
// 每个决策点的重放是 O(候选数 × 200 步)，候选数通常 ≤10。

import { createReadStream, writeFileSync, appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { identify } from '../games/guandan/identify.js';

// 关闭时间预算：保证同 seed 重放可复现（与 gen_dataset.mjs 同口径）
for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;

// argv 解析（支持位置参数与 --key value；不装包）
function parseArgs(argv) {
  const o = { n: 4000, label: 'replay', out: 'data/pairs_t5.jsonl', shuffleSeed: 20261201 };
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[i + 1];
      if (key === 'n') { o.n = Number(val); i++; }
      else if (key === 'label') { o.label = String(val).toLowerCase(); i++; }
      else if (key === 'out') { o.out = String(val); i++; }
      else if (key === 'shuffle-seed') { o.shuffleSeed = Number(val); i++; }
    } else pos.push(a);
  }
  if (pos[0] !== undefined) o.n = Number(pos[0]);
  if (pos[1] !== undefined) o.label = String(pos[1]).toLowerCase();
  return o;
}
const ARGS = parseArgs(process.argv.slice(2));
const SHUFFLE_SEED = ARGS.shuffleSeed;
const N = ARGS.n;
const LABEL_MODE = ARGS.label || 'replay';   // 默认 replay，不许悄悄用 proxy
const MAX_STEPS = 200;
const OUT = ARGS.out;

function seedRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 蓄水池抽样：流式读，内存中只留 N 条
const pool = [];
const rngPick = seedRng(SHUFFLE_SEED);
let seen = 0;
const rl = createInterface({ input: createReadStream('data/selfplay_t5.jsonl'), crlfDelay: Infinity });

const t0 = Date.now();
for await (const line of rl) {
  if (!line) continue;
  let d;
  try { d = JSON.parse(line); } catch { continue; }
  // 只留 play 类动作
  const at = d.action && (d.action.type === 'play' || d.action === 'play');
  if (!at) continue;
  // hand / played 必须是数组
  if (!Array.isArray(d.hand) || !Array.isArray(d.played)) continue;
  seen++;
  if (pool.length < N) {
    pool.push(d);
  } else {
    const j = Math.floor(rngPick() * seen);
    if (j < N) pool[j] = d;
  }
}

writeFileSync(OUT, '');   // 立即创建，便于观察

// ── 重建局面 ──────────────────────────────────────────────
// 记录只有：seed + gameId + played + prevPlay。
// 手牌 = 发牌(seed) − played（已验证 g0/g1 逐位一致，dealerSeat = gameId%4）。
function rebuild(rec) {
  const gi = Number(String(rec.gameId).slice(1));
  const dealerSeat = gi % 4;
  const g = createGame({
    seed: rec.seed,
    level: rec.level,
    dealerSeat,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, name: 'AI' + s, isAI: true, tier: 3 })),
  });
  const gone = new Set(rec.played);
  // 去掉已出的牌（注意 createGame 的 level 是字符串，rec.level 来自数据）
  for (let s = 0; s < 4; s++) g.hands[s] = g.hands[s].filter((c) => !gone.has(c.id));
  // lastPlay：记录只存 {type,power}，enumeratePlays 的 canBeat 只用这两个字段
  g.lastPlay = rec.prevPlay ? { seat: rec.lastPlaySeat, info: rec.prevPlay, cards: [] } : null;
  g.lastPlaySeat = rec.prevPlay ? rec.lastPlaySeat : null;
  g.currentSeat = rec.seat;
  g.phase = PHASE.PLAYING;
  g.finishRank = {};
  g.finished = [];
  g.seatPlays = {};
  g.responders = new Set();
  g.history = [];
  return g;
}

// 手牌 id 数组 → card 对象（用未知池索引，避免重复构造整副牌）
function cardsFromIds(hand, ids) {
  const want = new Set(ids);
  return hand.filter((c) => want.has(c.id));
}

// 强制 seat 出候选 c，然后 tier3 打到底，返回 seat 名次；err/超限返回 null
function replayRank(rec, base, cards) {
  // 每次重放必须用同一个随机源复位，保证候选间可比
  setRng(seedRng(rec.seed));
  const g = {
    ...base,
    hands: base.hands.map((h) => h.slice()),
    finishRank: { ...base.finishRank },
    finished: base.finished.slice(),
    seatPlays: {},
    responders: new Set(),
    history: [],
    lastPlay: base.lastPlay ? { ...base.lastPlay } : null,
    result: undefined,
    phase: PHASE.PLAYING,
  };
  const res = play(g, rec.seat, cards, 'play');
  if (!res.ok) return null;
  let steps = 1;
  while (g.phase === PHASE.PLAYING && steps < MAX_STEPS) {
    const s = g.currentSeat;
    const hand = g.hands[s] || [];
    if (!hand.length) break;
    const mv = decide(g, s, 3);
    const r = play(g, s, mv.cards, mv.action);
    if (!r.ok) return null;
    steps++;
    if (r.finished) break;
  }
  if (steps >= MAX_STEPS && g.phase === PHASE.PLAYING) return null;   // 超限丢弃
  const rank = g.finishRank[rec.seat];
  return rank ?? null;
}

// ── 主循环 ────────────────────────────────────────────────
const stats = {
  sampled: pool.length,
  points: 0,          // 有效决策点（≥2 候选且至少一个有 label）
  singleCand: 0,      // 单候选点（已丢弃，pairwise 无信息）
  buckets: { '2-5': 0, '6-10': 0, '11-20': 0, '21+': 0 },
  label1: 0, label0: 0, labelNull: 0,
  droppedPoints: 0,   // 整点丢弃（超步/err/全 null）
  allSame: 0,         // 全部同 label（pairwise 无信息）
};
function bucketOf(n) {
  if (n <= 5) return '2-5';
  if (n <= 10) return '6-10';
  if (n <= 20) return '11-20';
  return '21+';
}

const buf = [];
for (const rec of pool) {
  let base;
  try { base = rebuild(rec); } catch { stats.droppedPoints++; continue; }

  // 候选集：与生产 enumeratePlays 同源
  let plays;
  try { plays = enumeratePlays(base.hands[rec.seat], rec.level, base.lastPlay?.info || null); }
  catch { stats.droppedPoints++; continue; }
  if (!plays.length) { stats.droppedPoints++; continue; }
  // 1.1 单候选点直接丢弃：pairwise 无任何信息，留着只稀释训练信号
  if (plays.length < 2) { stats.singleCand++; continue; }

  const cands = [];
  let anyLabel = false;
  for (const p of plays) {
    let label = null, rank = null;
    if (LABEL_MODE === 'proxy') {
      // 代理信号：出完这手后剩余手数更少 → 1（不是胜负，输出中标注）
      const rest = base.hands[rec.seat].filter((c) => !p.cards.some((x) => x.id === c.id));
      const all = enumeratePlays(rest, rec.level, null);
      rank = all.length ? 1 : 2;
      label = rank === 1 ? 1 : 0;
    } else {
      const r = replayRank(rec, base, p.cards);
      if (r === null) { label = null; rank = null; }
      else { rank = r; label = r <= 2 ? 1 : 0; }
    }
    if (label === null) stats.labelNull++;
    else if (label === 1) { stats.label1++; anyLabel = true; }
    else { stats.label0++; anyLabel = true; }
    cands.push({
      cards: p.cards.map((c) => c.id),
      info: { type: p.info.type, power: p.info.power, size: p.cards.length },
      label, rank,
    });
  }

  if (!anyLabel) { stats.droppedPoints++; continue; }
  stats.points++;
  const nc = cands.length;
  stats.buckets[bucketOf(nc)]++;
  const labels = cands.map((c) => c.label).filter((l) => l !== null);
  const uniq = new Set(labels);
  if (uniq.size <= 1) stats.allSame++;

  buf.push(JSON.stringify({
    gameId: rec.gameId, seed: rec.seed, step: rec.step, seat: rec.seat,
    level: rec.level, nCand: nc,
    labelMode: LABEL_MODE,
    cands,
  }));
  if (buf.length >= 200) { appendFileSync(OUT, buf.join('\n') + '\n'); buf.length = 0; }
}
if (buf.length) appendFileSync(OUT, buf.join('\n') + '\n');

const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`扫描行数 ${seen}，采样数 ${stats.sampled}（seed=${SHUFFLE_SEED}），labelMode=${LABEL_MODE}`);
console.log(`有效决策点（≥2 候选） ${stats.points}`);
console.log(`单候选点 ${stats.singleCand}（已丢弃）`);
console.log(`整点丢弃（超步/err/全 null） ${stats.droppedPoints}，候选 err/null ${stats.labelNull}`);
console.log(`候选数分布（分桶）: ${JSON.stringify(stats.buckets)}`);
console.log(`标签 1=${stats.label1}  0=${stats.label0}  比例=${stats.label0 ? (stats.label1/stats.label0).toFixed(2) : 'inf'}:1`);
console.log(`全同 label（pairwise 无信息）点 ${stats.allSame}/${stats.points} (${stats.points ? (stats.allSame/stats.points*100).toFixed(1) : 0}%)`);
console.log(`输出 ${OUT}，耗时 ${elapsed}s`);
