// P1 第一阶段：可学习性检查 —— pairwise 逻辑回归（纯 JS 手写梯度下降）
//
// 从 data/pairs_t5.jsonl 构造 pairwise 样本：同一决策点内 (label=1, label=0) 的配对。
// 特征（按任务 2.2，用现成的）：
//   0  手数变化 = estimateHands(出前) − estimateHands(出后)
//   1..9 牌型 one-hot
//   10 power（归一）
//   11 cards.length（归一）
//   12 isBomb
//   13 isLead
// 手牌从源 t5 数据按 (gameId, step, seat) 流式反查（不整份读入）。
// 8:2 划分（固定 seed），只报 AUC 与权重，不调超参、不试多组特征。
//
// 用法: node tools/learn_pairs.mjs

import { readFileSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { buildDeck } from '../games/guandan/rules.js';
import { estimateHands } from '../games/guandan/foundation/enumeration.js';

const SPLIT_SEED = 20261202;
const LR = 0.05;
const EPOCHS = 200;
const L2 = 1e-4;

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

const TYPES = ['single', 'pair', 'triple', 'triple_pair', 'straight', 'consecutive_pairs', 'plate', 'bomb', 'four_kings'];
const D = 1 + TYPES.length + 4;
const FULL = buildDeck();
const BY_ID = new Map(FULL.map((c) => [c.id, c]));

// ── 反查手牌：流式扫 t5，按 gameId|step|seat 建索引 ──────────
const wanted = new Map();   // key -> 源记录
const pairLines = readFileSync('data/pairs_t5.jsonl', 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const keyOf = (d) => `${d.gameId}|${d.step}|${d.seat}`;
for (const d of pairLines) wanted.set(keyOf(d), false);

const rl = createInterface({ input: createReadStream('data/selfplay_t5.jsonl'), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line) continue;
  let d;
  try { d = JSON.parse(line); } catch { continue; }
  const k = `${d.gameId}|${d.step}|${d.seat}`;
  if (!wanted.has(k)) continue;
  wanted.set(k, d);
}
rl.close();

// ── 构造 pairwise 样本 ──────────────────────────────────────
function feature(cand, hand, level, isLead) {
  const f = new Array(D).fill(0);
  // 手数变化
  const before = estimateHands(hand, level);
  const used = new Set(cand.cards);
  const rest = hand.filter((c) => !used.has(c.id));
  const after = estimateHands(rest, level);
  f[0] = before - after;
  const ti = TYPES.indexOf(cand.info.type);
  if (ti >= 0) f[1 + ti] = 1;
  f[1 + TYPES.length] = (cand.info.power ?? 0) / 20;
  f[2 + TYPES.length] = cand.cards.length / 10;
  f[3 + TYPES.length] = (cand.info.type === 'bomb' || cand.info.type === 'four_kings') ? 1 : 0;
  f[4 + TYPES.length] = isLead ? 1 : 0;
  return f;
}

const samples = [];
let points = 0, skippedSame = 0, noHand = 0;
for (const d of pairLines) {
  points++;
  const pos = d.cands.filter((c) => c.label === 1);
  const neg = d.cands.filter((c) => c.label === 0);
  if (!pos.length || !neg.length) { skippedSame++; continue; }
  const src = wanted.get(keyOf(d));
  if (!src) { noHand++; continue; }
  const hand = src.hand.map((id) => BY_ID.get(id)).filter(Boolean);
  const isLead = !src.prevPlay;
  for (const a of pos) {
    for (const b of neg) {
      const fa = feature(a, hand, d.level, isLead);
      const fb = feature(b, hand, d.level, isLead);
      samples.push({ x: fa.map((v, i) => v - fb[i]), y: 1 });
    }
  }
}

// 8:2 划分
const rng = seedRng(SPLIT_SEED);
for (let i = samples.length - 1; i > 0; i--) {
  const j = Math.floor(rng() * (i + 1));
  [samples[i], samples[j]] = [samples[j], samples[i]];
}
const split = Math.floor(samples.length * 0.8);
const train = samples.slice(0, split);
const test = samples.slice(split);

// 逻辑回归
let w = new Array(D).fill(0);
function sigmoid(z) { return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)); }
function dot(x, wi) { let s = 0; for (let i = 0; i < x.length; i++) s += x[i] * wi[i]; return s; }
for (let ep = 0; ep < EPOCHS; ep++) {
  const g = new Array(D).fill(0);
  for (const { x, y } of train) {
    const err = sigmoid(dot(x, w)) - y;
    for (let i = 0; i < D; i++) g[i] += err * x[i] + L2 * w[i];
  }
  for (let i = 0; i < D; i++) w[i] -= LR * g[i] / train.length;
}

// 所有 pair 已定向为「胜者 > 负者」；dot(x,w)>0 = 方向正确。
// 对称展开 (A,1)/(B,0) 后，这个正确率即 pairwise AUC。
function auc(data) {
  let correct = 0;
  for (const { x } of data) if (dot(x, w) > 0) correct++;
  return data.length ? correct / data.length : 0;
}

console.log(`pairwise 样本 ${samples.length}（来自 ${points} 点，跳过同 label ${skippedSame}，缺手牌 ${noHand}）`);
console.log(`训练/测试 ${train.length}/${test.length}`);
console.log(`训练集 AUC ${(auc(train)*100).toFixed(1)}%  测试集 AUC ${(auc(test)*100).toFixed(1)}%`);
console.log(`权重（维度 ${D}）:`);
const names = ['handChange', ...TYPES, 'power', 'nCards', 'isBomb', 'isLead'];
names.forEach((n, i) => console.log(`  ${n}: ${w[i].toFixed(3)}`));
