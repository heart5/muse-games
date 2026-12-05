// v2 价值网训练：特征来自 replay_features（逐行重建局面），标签来自 RA 去噪数据。
// 纯 Node，无依赖：L2 逻辑回归 + Adam，按 gameId 切 train/val（同局不跨边）。
//
// 用法:
//   node tools/vnet/train_value2.mjs --in data/vnet/ra_t3.jsonl [--epochs 300] [--out data/value_model.json]
//
// 输入每行: { gameId, y, ...原数据集字段（hand/prevPlay/played/... 用于重算特征） }
// 输出: { version:2, weights, featureNames, normalize:{mu,sd}, ... }，
//       推理侧用 value_net2.js 的 predict(rowLikeObject)。

import { createReadStream, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { seatFeatures } from './replay_features.mjs';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const IN = arg('in', 'data/vnet/ra_t3.jsonl');
const OUT = arg('out', 'data/vnet/value_model2.json');
const EPOCHS = Number(arg('epochs', 200));
const LR = Number(arg('lr', 0.01));
const LAMBDA = Number(arg('lambda', 1e-4));
const CAP = Number(arg('cap', 0));       // 0 = 全量
const VAL_MOD = Number(arg('valmod', 5));
const BATCH = Number(arg('batch', 256));

function isValGame(gameId) {
  let h = 0;
  for (let i = 0; i < gameId.length; i++) h = (h * 31 + gameId.charCodeAt(i)) | 0;
  return ((h % VAL_MOD) + VAL_MOD) % VAL_MOD === 0;
}

// 特征名：用一条空局面探测（与 seatFeatures 实际输出保持一致）
const names = Object.keys(seatFeatures({
  seat: 0, level: '2', hand: [], partner: 27, opponents: [27, 27], played: [],
  prevPlay: null, lastPlaySeat: null, step: 0,
}));
const D = names.length;
const xs = [], ys = [], val = [];
let n = 0, skipped = 0;

const rl = createInterface({ input: createReadStream(IN), crlfDelay: Infinity });
const t0 = Date.now();
for await (const line of rl) {
  if (!line.trim()) continue;
  const r = JSON.parse(line);
  if (r.y === undefined || r.hand === undefined) { skipped++; continue; }
  const f = seatFeatures(r);
  const x = new Float32Array(D);
  let ok = true;
  for (let k = 0; k < D; k++) {
    const v = f[names[k]];
    if (!Number.isFinite(v)) { ok = false; break; }
    x[k] = v;
  }
  if (!ok) { skipped++; continue; }
  xs.push(x); ys.push(r.y); val.push(isValGame(r.gameId));
  n++;
  if (CAP && n >= CAP) break;
}
let nVal = 0;
for (const v of val) if (v) nVal++;
const nTr = n - nVal;
console.log(`样本 ${n}（跳过 ${skipped}）：train ${nTr} / val ${nVal}，特征 ${D} 维，读入 ${((Date.now() - t0) / 1000).toFixed(0)}s`);
if (nTr < 500 || nVal < 100) { console.error('样本不足'); process.exit(1); }

// 标准化（train 统计量）
const mu = new Float64Array(D), sd = new Float64Array(D);
for (let k = 0; k < D; k++) {
  let s = 0, c = 0;
  for (let i = 0; i < n; i++) if (!val[i]) { s += xs[i][k]; c++; }
  mu[k] = s / c;
  let v = 0;
  for (let i = 0; i < n; i++) if (!val[i]) { const d = xs[i][k] - mu[k]; v += d * d; }
  sd[k] = Math.sqrt(v / c) || 1;
}
for (let i = 0; i < n; i++) for (let k = 0; k < D; k++) xs[i][k] = (xs[i][k] - mu[k]) / sd[k];

const sig = (z) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));
const dot = (x) => { let z = 0; for (let k = 0; k < D; k++) z += w[k] * x[k]; return z; };
const w = new Float64Array(D);

function evaluate() {
  let brier = 0, cnt = 0, ssTot = 0;
  const arr = [];
  for (let i = 0; i < n; i++) {
    if (!val[i]) continue;
    const p = sig(dot(xs[i]));
    brier += (p - ys[i]) ** 2; ssTot += (ys[i] - 0.5) ** 2; cnt++;
    arr.push({ p, y: ys[i] });
  }
  arr.sort((a, b) => a.p - b.p);
  let nP = 0, nN = 0, rk = 0;
  for (let i = 0; i < arr.length; i++) if (arr[i].y >= 0.5) { nP++; rk += i + 1; } else nN++;
  const auc = nP && nN ? (rk - nP * (nP + 1) / 2) / (nP * nN) : 0.5;
  // 名次口径的「方向一致率」：软标签与 RA 的实际胜负（1/2 胜 vs 3/4 负）
  return { brier: brier / cnt, auc, r2: 1 - brier / ssTot };
}

const m1 = new Float64Array(D), m2 = new Float64Array(D), g = new Float64Array(D);
const b1 = 0.9, b2 = 0.999, eps = 1e-8;
let step = 0, best = null;
const order = () => {
  const idx = [];
  for (let i = 0; i < n; i++) if (!val[i]) idx.push(i);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
  return idx;
};
console.log(`训练 ${EPOCHS} epoch（Adam lr=${LR} λ=${LAMBDA}）...`);
for (let ep = 1; ep <= EPOCHS; ep++) {
  for (const idx of [order()]) {
    for (let b = 0; b < idx.length; b += BATCH) {
      const end = Math.min(b + BATCH, idx.length);
      g.fill(0);
      for (let q = b; q < end; q++) {
        const i = idx[q];
        const d = sig(dot(xs[i])) - ys[i];
        for (let k = 0; k < D; k++) g[k] += d * xs[i][k];
      }
      const inv = 1 / (end - b);
      step++;
      for (let k = 0; k < D; k++) {
        const gk = g[k] * inv + LAMBDA * w[k];
        m1[k] = b1 * m1[k] + (1 - b1) * gk;
        m2[k] = b2 * m2[k] + (1 - b2) * gk * gk;
        w[k] -= LR * (m1[k] / (1 - b1 ** step)) / (Math.sqrt(m2[k] / (1 - b2 ** step)) + eps);
      }
    }
  }
  if (ep % 10 === 0 || ep === 1) {
    const r = evaluate();
    if (!best || r.brier < best.r.brier) best = { r, w: Float64Array.from(w), ep };
    console.log(`  epoch ${String(ep).padStart(3)}  val AUC ${r.auc.toFixed(4)}  Brier ${r.brier.toFixed(5)}  R2 ${r.r2.toFixed(4)}${best.ep === ep ? '  *' : ''}`);
  }
}
const fin = best || { r: evaluate(), w, ep: EPOCHS };
// 权重换回「原始特征」坐标系：z = Σ w'·x_raw + b'
const wRaw = new Float64Array(D); let bRaw = 0;
for (let k = 0; k < D; k++) { wRaw[k] = fin.w[k] / sd[k]; bRaw -= fin.w[k] * mu[k] / sd[k]; }
const model = {
  version: 2,
  weights: Array.from(wRaw),
  bias: bRaw,
  featureNames: names,
  valAUC: fin.r.auc, valBrier: fin.r.brier, valR2: fin.r.r2,
  bestEpoch: fin.ep, trainSamples: nTr, valSamples: nVal,
  label: 'replay-averaging payoff → (ra+100)/200',
  trainedAt: new Date().toISOString(),
};
writeFileSync(OUT, JSON.stringify(model));
console.log(`\n最佳 epoch ${fin.ep}  val AUC ${fin.r.auc.toFixed(4)}  Brier ${fin.r.brier.toFixed(5)}  R2 ${fin.r.r2.toFixed(4)}`);
const top = names.map((nm, k) => [nm, fin.w[k]]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 12);
console.log('权重最大的特征:', top.map(([a, b]) => `${a}:${b.toFixed(2)}`).join('  '));
console.log(`模型 → ${OUT}`);
