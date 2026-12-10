// B 线步骤 2：小模型离线验证 —— 对手手牌预测
// 任务A：对手某家「是否含某点数」（含级牌/A/K 等逐 rank 二分类）
// 任务B：对手某家「能否压住上一手牌」（canBeat，belief_bench 同口径）
// 铁律8：真值只用对手真实手牌（opponentsHands），基线=多数类，不看 AUC。
// 用法: node tools/bline_train.mjs [数据.jsonl] [测试局占比，默认0.2]
import { buildDeck } from '../games/guandan/rules.js';
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { identify, canBeat } from '../games/guandan/identify.js';
import { parseCardId } from './vnet/replay_features.mjs';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const FILE = process.argv[2] || 'data/selfplay_bline_pilot.jsonl';
const TEST_FRAC = Number(process.argv[3] || 0.2);
const DECK = buildDeck();
const ORDER = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
const DECK_COUNT = new Map();
for (const c of DECK) { const k = c.isJoker ? 'J' : c.rank; DECK_COUNT.set(k, (DECK_COUNT.get(k)||0)+1); }

function handCounts(cards) {
  const m = new Map();
  for (const id of cards) { const c = parseCardId(id); const k = c.isJoker ? 'J' : c.rank; m.set(k, (m.get(k)||0)+1); }
  return m;
}
// 真值：对手真实手牌能否压住 info（belief_bench.reallyCanBeat 同口径）
function handCanBeat(handIds, info, level) {
  if (!handIds.length || !info) return false;
  const cards = handIds.map(parseCardId);
  return enumeratePlays(cards, level, info).some(o => canBeat(o.info, info));
}

// ── 样本抽取 ──
// A: 每行 × 两对手 × 每个出现可能性的 rank（限制 rank 集合为 2..A + J，13+1 个全采）
// B: 每行（非领出、prevPlay 存在）× 两对手
const samplesA = [], samplesB = [];
{
  const rl = createInterface({ input: createReadStream(FILE), crlfDelay: Infinity });
  let ln = 0;
  for await (const line of rl) {
    if (!line.trim()) continue;
    ln++;
    const r = JSON.parse(line);
    const oH = r.opponentsHands || [];
    if (oH.length !== 2) continue;
    const myC = handCounts(r.hand);
    const playedC = handCounts(r.played || []);
    const oppSizes = [oH[0].length, oH[1].length];
    const total = r.hand.length + (r.partnerHand||[]).length + oH[0].length + oH[1].length;

    for (let oi = 0; oi < 2; oi++) {
      const oppC = handCounts(oH[oi]);
      const otherOppC = handCounts(oH[1-oi]);
      // 任务A：每个 rank 一个样本
      for (const rk of [...ORDER, 'J']) {
        const deckN = DECK_COUNT.get(rk) || 0;
        const inPlayed = playedC.get(rk) || 0;
        const inMine = myC.get(rk) || 0;
        const outside = deckN - inPlayed - inMine;   // 可能分布在三家手里的张数
        if (outside <= 0 && !(oppC.get(rk) || 0)) continue;  // 无信息样本剔除（真值必为0，剔除防多数类虚高）
        // 特征（8 维）
        const f = [
          outside / 2,                                   // 该点数外部剩余
          oppSizes[oi] / 27,                             // 该对手手牌数
          oppSizes[1-oi] / 27,                           // 另一对手手牌数
          (r.partnerHand||[]).length / 27,               // 队友手牌数
          total / 108,                                   // 全局进度（剩牌占比）
          (r.hand.length) / 27,                          // 我的手牌数
          rk === r.level ? 1 : 0,                        // 是否级牌
          rk === 'J' ? 1 : 0,                            // 是否王
        ];
        const y = (oppC.get(rk) || 0) > 0 ? 1 : 0;
        samplesA.push({ gid: r.gameId, f, y, key: `${oi}:${rk}` });
      }
      // 任务B：能否压住 prevPlay
      if (r.prevPlay && r.lastPlaySeat !== r.seat && r.lastPlaySeat !== (r.seat+2)%4 && oppSizes[oi] > 0) {
        const info = { ...r.prevPlay, size: r.prevPlay.size ?? 1 };
        const y = handCanBeat(oH[oi], info, r.level) ? 1 : 0;
        // 特征：上一手牌力/张数 + 该对手手牌数 + 外部大牌
        const f = [
          (r.prevPlay.power || 0) / 15,
          Math.min(info.size ?? 1, 8) / 8,
          oppSizes[oi] / 27,
          oppSizes[1-oi] / 27,
          (r.hand.length) / 27,
          total / 108,
        ];
        samplesB.push({ gid: r.gameId, f, y, key: `${oi}` });
      }
    }
  }
}

// ── 按 gameId 切分 ──
function splitByGame(samples) {
  const gids = [...new Set(samples.map(s => s.gid))].sort();
  const testSet = new Set(gids.filter((_, i) => (i * 7919) % 1000 < TEST_FRAC * 1000));
  return {
    train: samples.filter(s => !testSet.has(s.gid)),
    test: samples.filter(s => testSet.has(s.gid)),
  };
}

// ── 逻辑回归（纯 JS，SGD）──
function trainLR(samples, dims, epochs = Number(process.env.BLINE_EPOCHS||8), lr0 = 0.15) {
  const w = new Array(dims).fill(0); let b = 0;
  for (let ep = 0; ep < epochs; ep++) {
    const lr = lr0 / (1 + ep * 0.5);
    for (let i = samples.length - 1; i > 0; i--) { const j = Math.floor(Math.random()*(i+1)); [samples[i],samples[j]]=[samples[j],samples[i]]; }
    for (const s of samples) {
      let z = b; for (let d = 0; d < dims; d++) z += w[d] * s.f[d];
      const p = 1 / (1 + Math.exp(-z));
      const g = p - s.y;
      for (let d = 0; d < dims; d++) w[d] -= lr * g * s.f[d];
      b -= lr * g;
    }
  }
  return { w, b };
}
function evalAcc(model, samples) {
  let correct = 0, pos = 0, predPos = 0, tp = 0;
  for (const s of samples) {
    let z = model.b; for (let d = 0; d < model.w.length; d++) z += model.w[d] * s.f[d];
    const p = 1 / (1 + Math.exp(-z));
    const said = p >= 0.5;
    if (said === (s.y === 1)) correct++;
    if (s.y === 1) pos++;
    if (said) { predPos++; if (s.y === 1) tp++; }
  }
  const posRate = samples.length ? pos / samples.length : 0;
  const base = Math.max(posRate, 1 - posRate);   // 多数类基线
  return { n: samples.length, acc: correct / (samples.length||1), base, lift: correct/(samples.length||1) - base, posRate, predPos: predPos/(samples.length||1) };
}

// ── 训练与评测 ──
for (const [name, samples, dims] of [['A:对手含某点数', samplesA, 8], ['B:对手能否压住', samplesB, 6]]) {
  const { train, test } = splitByGame(samples);
  const model = trainLR(train, dims);
  const tr = evalAcc(model, train), te = evalAcc(model, test);
  console.log(`\n=== 任务${name} ===`);
  console.log(`样本 train=${train.length} test=${test.length}  正样本率 train ${(100*tr.posRate).toFixed(1)}% / test ${(100*te.posRate).toFixed(1)}%`);
  console.log(`训练集 acc ${(100*tr.acc).toFixed(1)}% vs 多数类 ${(100*tr.base).toFixed(1)}% (lift ${tr.lift>=0?'+':''}${(100*tr.lift).toFixed(1)})`);
  console.log(`测试集 acc ${(100*te.acc).toFixed(1)}% vs 多数类 ${(100*te.base).toFixed(1)}% (lift ${te.lift>=0?'+':''}${(100*te.lift).toFixed(1)})`);
  console.log(`预测「有」比例 ${(100*te.predPos).toFixed(1)}%（对照正样本率，判断是否退化成全猜多数类）`);
}
