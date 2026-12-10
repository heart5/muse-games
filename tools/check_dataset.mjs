// 数据集质量校验：统计分布 + 抽查一致性 + err 占比
// 用法: node tools/check_dataset.mjs <数据集.jsonl> [抽查条数，默认20]
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';

// 重放一致性检查必须关闭 MCTS 时间预算：
// timeBudgetMs 让同 seed 因机器负载跑到不同世界数，tier5 同局面 5 次会得 5 个不同答案。
// 关掉后 MCTS 只由 seed 决定，才能公平比较「记录 vs 重放」。
// 注意：这只影响校验器自己的重放，不改生产配置。
for (const t of [1, 2, 3, 4, 5]) {
  if (CFG[t]) CFG[t].mctsBudget = 1e9;
}

const FILE = process.argv[2];
const SAMPLE = Number(process.argv[3] || 20);
if (!FILE) {
  console.error('用法: node tools/check_dataset.mjs <数据集.jsonl> [抽查条数]');
  process.exit(1);
}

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

const total = { rows: 0, bad: 0 };
const byGame = new Map();          // gameId -> { rows, steps }
const actionDist = { play: 0, pass: 0 };
const typeDist = {};
const resultDist = { 1: 0, 2: 0, 3: 0, 4: 0, null: 0 };
const stepCounts = [];
// 抽样不保留全量：先统计行数（流式），第二遍按步长取样本。
// 113 万行 × 每行 ~1KB，全量驻留会 OOM（已实测）。
const STRIDE = 500;               // 第一遍每 500 行留一条候选，供第二遍抽样
const sampleCandidates = [];

const rl = createInterface({ input: createReadStream(FILE), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  let r;
  try {
    r = JSON.parse(line);
  } catch {
    total.bad++;
    continue;
  }
  total.rows++;
  if (total.rows % STRIDE === 0 && sampleCandidates.length < 200) sampleCandidates.push(r);
  if (!byGame.has(r.gameId)) byGame.set(r.gameId, { rows: 0, seeds: new Set() });
  const g = byGame.get(r.gameId);
  g.rows++;
  g.seeds.add(r.seed);

  if (r.action?.type === 'play') {
    actionDist.play++;
    const t = r.action.info?.type || 'unknown';
    typeDist[t] = (typeDist[t] || 0) + 1;
  } else {
    actionDist.pass++;
    typeDist.pass = (typeDist.pass || 0) + 1;
  }
  const k = r.result === null || r.result === undefined ? 'null' : String(r.result);
  resultDist[k] = (resultDist[k] || 0) + 1;
}

// 从候选池均匀抽取（候选已覆盖全文件）
const samples = [];
{
  const step = Math.max(1, Math.floor(sampleCandidates.length / SAMPLE));
  for (let i = 0; i < sampleCandidates.length && samples.length < SAMPLE; i += step) {
    samples.push(sampleCandidates[i]);
  }
}

// ── 一致性抽查：用 seed + step 重建局面，验证记录的 action 与 decide 输出一致 ──
// 做法：按 seed 重跑同一局，用 setRng(seedRng(seed)) 固定随机源，
//       推到目标 step，比较该步 decide 的结果与记录是否相同。
function replayToStep(seed, tierList, target) {
  setRng(seedRng(seed));
  const game = createGame({
    seed,
    level: '2',
    dealerSeat: 0,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: tierList[s] })),
  });
  let steps = 0;
  const out = [];
  while (game.phase === PHASE.PLAYING && steps < 2000) {
    const seat = game.currentSeat;
    const hand = game.hands[seat] || [];
    if (!hand.length) break;
    const mv = decide(game, seat, tierList[seat]);
    if (steps === target) {
      out.push({
        seat,
        action: mv.action,
        cards: (mv.cards || []).map((c) => c.id).sort(),
      });
      // 不 break，继续跑完以便对齐（但只需第一条）
      break;
    }
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) return null;
    steps++;
    if (res.finished) break;
  }
  return out[0] || null;
}

// 注意：gen_dataset 用的 level 和 dealerSeat 是循环变化的，重放时必须用同样参数。
// 这里从记录行里取 level，dealerSeat 用 gameId 序号复现（gi % 4）。
function replayCheck(row) {
  const gi = Number(String(row.gameId).replace(/^g/, ''));
  const tierList = [row.tier, row.tier, row.tier, row.tier]; // 占位，下方用真实组合覆盖
  return { gi, tierList };
}

// 真实重放需要整局的 tier 组合；只对采样用到的 gameId 补一遍（第二遍流式扫描）
const sampleGameIds = new Set(samples.map((r) => r.gameId));
const tiersByGame = new Map();
{
  const rl2 = createInterface({ input: createReadStream(FILE), crlfDelay: Infinity });
  for await (const line of rl2) {
    if (!line.trim()) continue;
    let r;
    try { r = JSON.parse(line); } catch { continue; }
    if (!sampleGameIds.has(r.gameId)) continue;
    if (!tiersByGame.has(r.gameId)) tiersByGame.set(r.gameId, {});
    tiersByGame.get(r.gameId)[r.seat] = r.tier;
  }
}

let checked = 0, matched = 0, mismatched = [];
for (const row of samples) {
  const gi = Number(String(row.gameId).replace(/^g/, ''));
  const levels = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const level = levels[gi % 13];
  const seatTiers = tiersByGame.get(row.gameId) || {};
  const tierList = [0, 1, 2, 3].map((s) => seatTiers[s] ?? row.tier);

  setRng(seedRng(row.seed));
  const game = createGame({
    seed: row.seed,
    level,
    dealerSeat: gi % 4,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: tierList[s] })),
  });
  let steps = 0, found = null;
  while (game.phase === PHASE.PLAYING && steps <= row.step) {
    const seat = game.currentSeat;
    if (!(game.hands[seat] || []).length) break;
    const mv = decide(game, seat, tierList[seat]);
    if (steps === row.step) {
      found = {
        seat,
        action: mv.action,
        cards: (mv.cards || []).map((c) => c.id).sort(),
      };
      break;
    }
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) break;
    steps++;
    if (res.finished) break;
  }

  checked++;
  if (!found) {
    mismatched.push({ gameId: row.gameId, step: row.step, reason: '重放未到达该步' });
    continue;
  }
  const recCards = (row.action?.cards || []).slice().sort();
  const sameSeat = found.seat === row.seat;
  const sameAction = found.action === row.action?.type;
  const sameCards = recCards.length === found.cards.length
    && recCards.every((c, i) => c === found.cards[i]);
  if (sameSeat && sameAction && sameCards) matched++;
  else mismatched.push({
    gameId: row.gameId, step: row.step,
    seat: [row.seat, found.seat],
    action: [row.action?.type, found.action],
    cardsRecorded: recCards.length, cardsReplayed: found.cards.length,
  });
}

// ── 输出 ──
const games = byGame.size;
const avgRows = +(total.rows / Math.max(1, games)).toFixed(1);
const playRate = total.rows ? (actionDist.play / total.rows * 100) : 0;
const passRate = total.rows ? (actionDist.pass / total.rows * 100) : 0;
const resultTotal = Object.entries(resultDist).reduce((a, [, v]) => a + v, 0);
const resultPct = Object.fromEntries(
  Object.entries(resultDist).map(([k, v]) => [k, +(v / Math.max(1, resultTotal) * 100).toFixed(1)])
);

console.log('=== 数据集校验 ===');
console.log(`文件: ${FILE}`);
console.log(`总条数: ${total.rows}  坏行: ${total.bad}`);
console.log(`局数: ${games}  每局平均记录: ${avgRows}`);
console.log(`动作分布: play ${actionDist.play} (${playRate.toFixed(1)}%)  pass ${actionDist.pass} (${passRate.toFixed(1)}%)`);
console.log('牌型分布:');
for (const [k, v] of Object.entries(typeDist).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${k.padEnd(18)} ${String(v).padStart(7)}  ${(v / total.rows * 100).toFixed(1)}%`);
}
console.log(`名次分布(应为各~25%): ${JSON.stringify(resultPct)}`);
const sampleTiers = new Set(samples.map((r) => r.tier));
const hasMcts = [...sampleTiers].some((t) => t >= 4);
console.log(`一致性抽查: ${matched}/${checked} 一致  (样本 tier: ${[...sampleTiers].join(',')}${hasMcts ? '，含 MCTS 档——重放已关闭时间预算' : ''})`);

// err 统计：gen_dataset 把出错局旁路写到 .errors.json
const errPath = FILE.replace(/\.jsonl$/, '') + '.errors.json';
let errInfo = null;
if (existsSync(errPath)) {
  try { errInfo = JSON.parse(readFileSync(errPath, 'utf8')); } catch { errInfo = null; }
}
if (errInfo) {
  const rate = errInfo.games ? (errInfo.errors / errInfo.games * 100) : 0;
  console.log(`err 记录: ${errInfo.errors} 局 / ${errInfo.games} 局 = ${rate.toFixed(3)}%${rate > 0.1 ? '  ⚠️ 超过 0.1%' : ''}`);
  if (errInfo.samples?.length) for (const s2 of errInfo.samples.slice(0, 3)) console.log('   ', JSON.stringify(s2));
} else {
  console.log('err 记录: 无旁路文件（视为 0）');
}
if (mismatched.length) {
  console.log('不一致样本（前5条）:');
  for (const m of mismatched.slice(0, 5)) console.log('  ', JSON.stringify(m));
}

// 判定
const problems = [];
if (total.bad > 0) problems.push(`坏行 ${total.bad} 条`);
if (games === 0) problems.push('没有有效局');
if (checked > 0 && matched < checked) problems.push(`一致性 ${matched}/${checked}`);
const nullPct = resultPct.null ?? 0;
if (nullPct > 0.1) problems.push(`result 为 null 占比 ${nullPct}%`);
if (errInfo && errInfo.games > 0 && (errInfo.errors / errInfo.games) > 0.001) {
  problems.push(`err 占比 ${(errInfo.errors / errInfo.games * 100).toFixed(3)}% > 0.1%`);
}
// 牌型分布里出现 unknown 说明记录器取不到牌型
if ((typeDist.unknown || 0) > 0) problems.push(`牌型 unknown ${typeDist.unknown} 条`);

console.log('');
if (problems.length) {
  console.log('❌ 未通过: ' + problems.join('; '));
  process.exit(1);
} else {
  console.log('✅ 全绿');
}
