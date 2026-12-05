// 赢面预测器训练器：纯 Node 手写 L2 逻辑回归，无外部依赖
// 用法: node tools/train_value.mjs <train.jsonl> <out_model.json> [maxLines]
//   例: node tools/train_value.mjs data/selfplay_t3.jsonl data/value_model.json
//
// 做法：
//   · 只读流式扫描 JSONL，按 gameId hash 切 train/val（同一局不跨边，防泄漏）
//   · 蓄水池抽样：train 最多 30 万条、val 最多 5 万条（Float32 存储，内存 ~30MB）
//   · 全批量梯度下降：sigmoid(w·x)，梯度 (p-y)·x + λw，200 epoch
//   · 输出 model.json + 控制台 val logloss / AUC

import { createReadStream } from 'node:fs';
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { featurize, FEATURE_COUNT, FEATURE_NAMES } from '../games/guandan/value_net.js';

const TRAIN_FILE = process.argv[2];
const OUT_FILE = process.argv[3] || 'data/value_model.json';
const MAX_LINES = Number(process.argv[4] || 0);       // 0 = 全部

if (!TRAIN_FILE) {
  console.error('用法: node tools/train_value.mjs <train.jsonl> <out_model.json> [maxLines]');
  process.exit(1);
}

// ── 超参（任务书指定） ──
const LABEL_WEIGHTS = { 1: 1.0, 2: 0.6, 3: 0.3, 4: 0.0 };
const LAMBDA = 1e-4;
const LR = 0.1;
const EPOCHS = 200;
const LOG_EVERY = 20;
const TRAIN_CAP = 300000;
const VAL_CAP = 50000;

// 按 gameId 切分：hash % 5 === 0 → val，其余 train
function isValGame(gameId) {
  let h = 0;
  for (let i = 0; i < gameId.length; i++) h = (h * 31 + gameId.charCodeAt(i)) | 0;
  return ((h % 5) + 5) % 5 === 0;
}

// 蓄水池抽样器：结构化存 Float32，避免 113 万条全量驻留
function makeReservoir(cap) {
  return {
    cap,
    n: 0,
    x: new Float32Array(cap * FEATURE_COUNT),
    y: new Float32Array(cap),
    add(vec, label) {
      if (this.n < cap) {
        const o = this.n * FEATURE_COUNT;
        for (let i = 0; i < FEATURE_COUNT; i++) this.x[o + i] = vec[i];
        this.y[this.n] = label;
        this.n++;
      } else {
        // 蓄水池：以 cap/n 概率替换随机一条
        const j = Math.floor(Math.random() * this.n);
        if (j < cap) {
          const o = j * FEATURE_COUNT;
          for (let i = 0; i < FEATURE_COUNT; i++) this.x[o + i] = vec[i];
          this.y[j] = label;
        }
      }
    },
    count() { return this.n; },
  };
}

const train = makeReservoir(TRAIN_CAP);
const val = makeReservoir(VAL_CAP);
let lines = 0, bad = 0, skippedLabel = 0;
const gameSeen = new Set();       // 只为统计切分比例，不存全量

console.log(`读取 ${TRAIN_FILE} ...`);
const rl = createInterface({ input: createReadStream(TRAIN_FILE), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  lines++;
  if (MAX_LINES && lines > MAX_LINES) break;
  let rec;
  try { rec = JSON.parse(line); } catch { bad++; continue; }
  const label = LABEL_WEIGHTS[rec.result];
  if (label === undefined) { skippedLabel++; continue; }
  const vec = featurize(rec);
  const sink = isValGame(String(rec.gameId)) ? val : train;
  sink.add(vec, label);
  if (gameSeen.size < 30000) gameSeen.add(rec.gameId);
}

const nTrain = train.count();
const nVal = val.count();
console.log(`扫描 ${lines} 行，坏行 ${bad}，label 异常 ${skippedLabel}`);
console.log(`train ${nTrain} 条 / val ${nVal} 条（蓄水池上限 ${TRAIN_CAP}/${VAL_CAP}）`);
if (nTrain < 1000 || nVal < 200) {
  console.error('样本不足，无法训练');
  process.exit(1);
}

const w = new Float64Array(FEATURE_COUNT);     // 权重全 0 起步

function sigmoid(z) {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

function loglossAndGrad(res, grad) {
  let loss = 0;
  if (grad) grad.fill(0);
  const n = res.count();
  for (let i = 0; i < n; i++) {
    const o = i * FEATURE_COUNT;
    let z = 0;
    for (let k = 0; k < FEATURE_COUNT; k++) z += w[k] * res.x[o + k];
    const p = sigmoid(z);
    const y = res.y[i];
    // soft label 的交叉熵
    loss -= y * Math.log(p + 1e-12) + (1 - y) * Math.log(1 - p + 1e-12);
    if (grad) {
      const d = p - y;
      for (let k = 0; k < FEATURE_COUNT; k++) grad[k] += d * res.x[o + k];
    }
  }
  return loss / n;
}

// AUC：Mann-Whitney U（按预测值排序后统计正负样本 rank 和）
function auc(res) {
  const n = res.count();
  const arr = new Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * FEATURE_COUNT;
    let z = 0;
    for (let k = 0; k < FEATURE_COUNT; k++) z += w[k] * res.x[o + k];
    arr[i] = { p: sigmoid(z), y: res.y[i] };
  }
  arr.sort((a, b) => a.p - b.p);
  // soft label 二分：result 1/2 (y>=0.5) 为正，3/4 (y<0.5) 为负
  // 同分时按 rank 平均值处理（这里预测值连续，同分极少）
  let posRankSum = 0, nPos = 0, nNeg = 0;
  for (let i = 0; i < n; i++) {
    if (arr[i].y >= 0.5) { posRankSum += i + 1; nPos++; }
    else nNeg++;
  }
  if (!nPos || !nNeg) return 0.5;
  return (posRankSum - nPos * (nPos + 1) / 2) / (nPos * nNeg);
}

const grad = new Float64Array(FEATURE_COUNT);
console.log(`\n训练 ${EPOCHS} epoch（lr=${LR}, λ=${LAMBDA}）...`);
for (let ep = 1; ep <= EPOCHS; ep++) {
  const loss = loglossAndGrad(train, grad);
  for (let k = 0; k < FEATURE_COUNT; k++) {
    w[k] -= LR * (grad[k] / nTrain + LAMBDA * w[k]);
  }
  if (ep % LOG_EVERY === 0 || ep === 1) {
    const vl = loglossAndGrad(val, null);
    console.log(`  epoch ${String(ep).padStart(3)}  train logloss ${loss.toFixed(4)}  val logloss ${vl.toFixed(4)}`);
  }
}

const valLoss = loglossAndGrad(val, null);
const valAuc = auc(val);
console.log(`\n最终 val logloss ${valLoss.toFixed(4)}  val AUC ${valAuc.toFixed(4)}`);

const model = {
  weights: Array.from(w),
  featureNames: FEATURE_NAMES,
  featureCount: FEATURE_COUNT,
  logloss: valLoss,
  valAUC: valAuc,
  trainedAt: new Date().toISOString(),
  labelWeights: LABEL_WEIGHTS,
  trainLines: lines,
  trainSamples: nTrain,
  valSamples: nVal,
  lambda: LAMBDA,
  lr: LR,
  epochs: EPOCHS,
};
writeFileSync(OUT_FILE, JSON.stringify(model));
console.log(`模型已写入 ${OUT_FILE}`);

if (valAuc < 0.72) {
  console.error('⚠️ val AUC < 0.72，未达验收线，先查特征归一化，不要靠加 epoch 凑数');
  process.exit(2);
}
console.log('✅ AUC 达标');
