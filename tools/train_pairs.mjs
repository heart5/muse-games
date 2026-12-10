// P1 第 2 步：pairwise 排序器训练（独立文件，只训练不接入生产）
//
// 读 data/pairs_t5.jsonl，构造 pairwise 样本：
//   (label=1) × (label=0) → 正样本 y=1，特征 = A − B
//   (label=0) × (label=1) → 对称负样本 y=0，特征 = B − A（取负）
//   label=null 跳过；全同 label 的点跳过。
//
// 特征只用决策时可获得的信息（手牌从源 t5 按 gameId|step|seat 流式反查）：
//   f1 出牌后 estimateHands 变化量（handsNow − handsLeft）
//   f2 出的张数 cards.length
//   f3 info.power
//   f4 该手平均牌力 avg(power)
//   f5 是否炸弹
//   f6 是否领出
//   f7 牌型 one-hot（前 6 类 + other）
// 纯 JS 逻辑回归：sigmoid(w·x+b)、交叉熵 + L2(λ=1e-3)、全批量 GD 300 轮、lr=0.05。
// 8:2 划分，split-seed 777。只跑这一组超参。
//
// 用法: node tools/train_pairs.mjs [--split-seed 777] [--pairs data/pairs_t5.jsonl]

import { readFileSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { buildDeck } from '../games/guandan/rules.js';
import { estimateHands } from '../games/guandan/foundation/enumeration.js';
import { power as evalPower } from '../games/guandan/evaluation.js';

// ── argv ────────────────────────────────────────────────────
function parseArgs(argv) {
  const o = { splitSeed: 777, pairs: 'data/pairs_t5.jsonl' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--split-seed') { o.splitSeed = Number(argv[i + 1]); i++; }
    else if (argv[i] === '--pairs') { o.pairs = String(argv[i + 1]); i++; }
  }
  return o;
}
const ARGS = parseArgs(process.argv.slice(2));

// ── 常量 ────────────────────────────────────────────────────
const LR = 0.05;
const EPOCHS = 300;
const L2 = 1e-3;
const TYPES6 = ['single', 'pair', 'triple', 'straight', 'consecutive_pairs', 'plate'];
const DIM = 6 + 7;          // f1..f6 + 7 个 one-hot（6 类 + other）
const FULL = buildDeck();
const BY_ID = new Map(FULL.map((c) => [c.id, c]));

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

// 牌力（与 ai.js power 同口径，转调 L0 唯一牌力出口 evaluation.power）
function power(c, level) {
  return evalPower(c, level);
}

// ── 读 pairs（流式按行）────────────────────────────────────
const pairLines = [];
{
  const rl = createInterface({ input: createReadStream(ARGS.pairs), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    try { pairLines.push(JSON.parse(line)); } catch {}
  }
  rl.close();
}

// ── 反查手牌：流式扫源 t5，按 gameId|step|seat ─────────────
const keyOf = (d) => `${d.gameId}|${d.step}|${d.seat}`;
const wanted = new Set(pairLines.map(keyOf));
const srcMap = new Map();
{
  const rl = createInterface({ input: createReadStream('data/selfplay_t5.jsonl'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const k = `${d.gameId}|${d.step}|${d.seat}`;
    if (wanted.has(k) && !srcMap.has(k)) srcMap.set(k, d);
  }
  rl.close();
}

// ── 特征 ────────────────────────────────────────────────────
function feature(cand, hand, level, isLead) {
  const f = new Array(DIM).fill(0);
  // f1 手数变化
  const before = estimateHands(hand, level);
  const used = new Set(cand.cards);
  const rest = hand.filter((c) => !used.has(c.id));
  const after = estimateHands(rest, level);
  f[0] = before - after;
  // f2 张数
  f[1] = cand.cards.length;
  // f3 power
  f[2] = cand.info.power ?? 0;
  // f4 平均牌力
  const cards = cand.cards.map((id) => BY_ID.get(id)).filter(Boolean);
  f[3] = cards.length ? cards.reduce((a, c) => a + power(c, level), 0) / cards.length : 0;
  // f5 炸弹
  f[4] = (cand.info.type === 'bomb' || cand.info.type === 'four_kings') ? 1 : 0;
  // f6 领出
  f[5] = isLead ? 1 : 0;
  // f7 牌型 one-hot
  const ti = TYPES6.indexOf(cand.info.type);
  f[6 + (ti >= 0 ? ti : 6)] = 1;   // 其余归 other（下标 6）
  return f;
}

// ── 构造 pairwise 样本 ─────────────────────────────────────
const samples = [];
let points = 0, skippedSame = 0, noHand = 0, posPairs = 0;
for (const d of pairLines) {
  points++;
  const pos = d.cands.filter((c) => c.label === 1);
  const neg = d.cands.filter((c) => c.label === 0);
  if (!pos.length || !neg.length) { skippedSame++; continue; }
  const src = srcMap.get(keyOf(d));
  if (!src) { noHand++; continue; }
  const hand = src.hand.map((id) => BY_ID.get(id)).filter(Boolean);
  const isLead = !src.prevPlay;
  for (const a of pos) {
    const fa = feature(a, hand, d.level, isLead);
    for (const b of neg) {
      const fb = feature(b, hand, d.level, isLead);
      const dx = fa.map((v, i) => v - fb[i]);
      // 正样本：A 优于 B
      samples.push({ x: dx, y: 1, ruleMore: fa[1] - fb[1], ruleLowPower: fb[2] - fa[2] });
      // 对称负样本：特征取负
      samples.push({ x: dx.map((v) => -v), y: 0, ruleMore: -(fa[1] - fb[1]), ruleLowPower: -(fb[2] - fa[2]) });
      posPairs++;
    }
  }
}

// ── 8:2 划分 ───────────────────────────────────────────────
const rng = seedRng(ARGS.splitSeed);
for (let i = samples.length - 1; i > 0; i--) {
  const j = Math.floor(rng() * (i + 1));
  [samples[i], samples[j]] = [samples[j], samples[i]];
}
const split = Math.floor(samples.length * 0.8);
const train = samples.slice(0, split);
const test = samples.slice(split);

// ── 逻辑回归（全批量 GD）───────────────────────────────────
let w = new Array(DIM).fill(0);
let b = 0;
function sigmoid(z) { return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)); }
function score(x, wi, bi) { let s = bi; for (let i = 0; i < x.length; i++) s += x[i] * wi[i]; return s; }

for (let ep = 0; ep < EPOCHS; ep++) {
  const gw = new Array(DIM).fill(0);
  let gb = 0;
  for (const { x, y } of train) {
    const err = sigmoid(score(x, w, b)) - y;
    for (let i = 0; i < DIM; i++) gw[i] += err * x[i];
    gb += err;
  }
  for (let i = 0; i < DIM; i++) w[i] -= LR * (gw[i] / train.length + L2 * w[i]);
  b -= LR * gb / train.length;
}

// ── 指标 ────────────────────────────────────────────────────
function aucOn(data, scoreFn) {
  // Mann-Whitney U：按分数升序，同名次取平均秩；返回 0~1（0.5 = 随机）
  const arr = data.map((s) => ({ y: s.y, sc: scoreFn(s) })).sort((a, b) => a.sc - b.sc);
  let rankSum = 0, i = 0;
  while (i < arr.length) {
    let j = i + 1;
    while (j < arr.length && arr[j].sc === arr[i].sc) j++;
    const avgRank = (i + 1 + j) / 2;   // 名次 i+1..j 的平均
    for (let k = i; k < j; k++) if (arr[k].y === 1) rankSum += avgRank;
    i = j;
  }
  const nPos = data.filter((s) => s.y === 1).length;
  const nNeg = data.length - nPos;
  return (rankSum - nPos * (nPos + 1) / 2) / (nPos * nNeg);
}

const modelScore = (s) => score(s.x, w, b);
const trainAuc = aucOn(train, modelScore);
const testAuc = aucOn(test, modelScore);
const testAcc = test.filter((s) => (modelScore(s) >= 0 ? 1 : 0) === s.y).length / test.length;

// 基线：随机 0.5；总出牌张数更多者为优；牌力更低者为优
const baseRandom = 0.5;
const baseMore = aucOn(test, (s) => s.ruleMore);
const baseLowPower = aucOn(test, (s) => s.ruleLowPower);

// ── 输出 ────────────────────────────────────────────────────
console.log(`决策点 ${points}，跳过同 label ${skippedSame}，缺手牌 ${noHand}；正样本对 ${posPairs}`);
console.log(`pairwise 样本 ${samples.length}（含对称负样本），训练/测试 ${train.length}/${test.length}`);
console.log(`训练集 AUC ${(trainAuc*100).toFixed(1)}%  测试集 AUC ${(testAuc*100).toFixed(1)}%  差 ${((trainAuc-testAuc)*100).toFixed(1)} 点`);
console.log(`测试集准确率 ${(testAcc*100).toFixed(1)}%`);
console.log('');
console.log('基线对照（测试集）:');
console.log(`  随机排序 AUC 50.0%`);
console.log(`  出牌张数更多者为优 AUC ${(baseMore*100).toFixed(1)}%`);
console.log(`  牌力更低者为优 AUC ${(baseLowPower*100).toFixed(1)}%`);
console.log('');
console.log(`权重（DIM=${DIM}，截距 b=${b.toFixed(3)}）:`);
const names = ['f1_手数变化', 'f2_张数', 'f3_power', 'f4_平均牌力', 'f5_炸弹', 'f6_领出',
  ...TYPES6.map((t) => 'f7_' + t), 'f7_other'];
names.forEach((n, i) => console.log(`  ${n}: ${w[i].toFixed(3)}`));
