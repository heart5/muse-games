// 引擎运行入口：只通过 engines/ 注册表调用引擎，不直接 import ai.js。
// 用法：
//   node tools/engine_run.mjs --list
//   node tools/engine_run.mjs --engine v1 --games 30 [--tiers 3,5]
//   node tools/engine_run.mjs --engine v2 --series 60 [--tiers 3,5]   # 连续多局系列赛
// 系列赛把上局结果带入下局（升级 + 进贡/还贡），贡还阶段由引擎 decideTribute 决策。
import { createGame, play, submitTribute, aiTributeCard, PHASE } from '../games/guandan/game.js';
import { listEngines, getEngine, decideWith, DEFAULT_ENGINE } from '../games/guandan/engines/index.js';

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
}

if (args.includes('--list')) {
  console.log('可用 AI 引擎：');
  for (const e of listEngines()) {
    console.log(`  ${e.id.padEnd(6)} ${e.label}  [${e.capabilities.join(', ')}]`);
  }
  console.log(`默认引擎：${DEFAULT_ENGINE}`);
  process.exit(0);
}

const engineId = arg('--engine', DEFAULT_ENGINE);
const games = Number(arg('--games', 10));
const series = arg('--series', null);
const tiers = (arg('--tiers', '3,5')).split(',').map(Number);
const engine = getEngine(engineId);
console.log(`引擎=${engine.id} ${engine.name} | ${series ? `系列赛 ${series} 轮` : `${games} 局`} | 档位 ${tiers.join(' vs ')}`);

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

// 关闭时间预算，保证同 seed 可复现（确定性口径见 eval_core.mjs）
if (typeof engine.config === 'function') {
  const cfg = engine.config();
  if (cfg) for (const t of [1, 2, 3, 4, 5]) if (cfg[t]) cfg[t].mctsBudget = 1e9;
}

// ── 系列赛模式：连续多局，上局结果带入下局（触发进贡/还贡）──────────
function runOneGame(seed, seatTiers, levelNum, lastRanks) {
  setGlobalRng(seedRng(seed));
  const game = createGame({
    seed, level: String(levelNum), dealerSeat: 0,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: seatTiers[s] })),
    lastResult: lastRanks ? { ranks: lastRanks } : null,
  });
  let steps = 0;
  let tributeActions = 0;
  const tributeLog = [];
  // 进贡阶段：引擎 decideTribute 选牌（无该口则用内置）
  while (game.phase === PHASE.TRIBUTE && steps < 100) {
    const t = game.tributeTask;
    if (!t) break;
    const seat = t.from;
    let card = null;
    if (typeof engine.decideTribute === 'function') {
      const r = engine.decideTribute(game, seat);
      card = r && r.card ? r.card : null;
    }
    if (!card) card = aiTributeCard(game, seat);
    if (!card) break;
    // 先快照再提交：submitTribute 会原地改 tributeTask（kind/from/to 翻转）
    const snapKind = t.kind, snapFrom = seat, snapTo = t.to;
    const res = submitTribute(game, seat, card.id);
    if (!res.ok) return { err: `tribute seat=${seat} ${res.error}` };
    tributeActions++;
    tributeLog.push({ type: snapKind, from: snapFrom, to: snapTo, rank: card.rank, suit: card.suit });
    steps++;
    if (res.done) break;
  }
  while (game.phase === PHASE.PLAYING && steps < 2000) {
    const seat = game.currentSeat;
    const mv = decideWith(engineId, game, seat, seatTiers[seat]);
    const r = play(game, seat, mv.cards, mv.action);
    if (!r.ok) return { err: `seat=${seat} ${mv.action} ${r.error}` };
    steps++;
    if (r.finished) break;
  }
  return { game, tributeActions, tributeLog };
}

if (series) {
  const rounds = Number(series);
  const [a, b] = tiers;
  let aSeriesWin = 0, bSeriesWin = 0, errs = 0;
  let totalTribute = 0;
  const tributeDetail = [];
  for (let i = 0; i < rounds; i++) {
    const swap = i % 2 === 1;
    const seatTiers = swap ? [b, a, b, a] : [a, b, a, b];
    // 链长 3：第一局无贡还，后两局必有；级别从 2 开始按胜方升级累进
    let levelNum = 2, lastRanks = null;
    let chainA = 0, chainB = 0;
    for (let j = 0; j < 3; j++) {
      const seed = 9000 + i * 31 + j * 7 + a * 100 + b;
      const r = runOneGame(seed, seatTiers, levelNum, lastRanks);
      if (r.err) { errs++; break; }
      const res = r.game.result;
      totalTribute += r.tributeActions;
      tributeDetail.push(...r.tributeLog.map((x) => ({ ...x, seed })));
      const aSeatsAreEven = !swap;
      const winnerIsEven = res.winnerSeat === 0 || res.winnerSeat === 2;
      if (winnerIsEven === aSeatsAreEven) chainA++; else chainB++;
      // 继承：胜方升级（up 级封顶 A=14），败方名次用于贡还配对
      levelNum = Math.min(14, levelNum + Number(res.up || 1));
      lastRanks = res.ranks;
    }
    if (chainA >= chainB) aSeriesWin++; else bSeriesWin++;
  }
  console.log(`系列赛：tier${a} 链胜 ${aSeriesWin} / tier${b} 链胜 ${bSeriesWin}  err=${errs}`);
  console.log(`进贡动作总计 ${totalTribute} 次（含还贡）`);
  if (args.includes('--tribute-log')) {
    const lines = tributeDetail.slice(0, 40).map((x) =>
      `seed=${x.seed} ${x.type} ${x.from}→${x.to} ${x.suit}${x.rank}`);
    console.log(lines.join('\n'));
  }
} else {
  let aWin = 0, bWin = 0, errs = 0;
  const [a, b] = tiers;
  for (let i = 0; i < games; i++) {
    const swap = i % 2 === 1;
    const seatTiers = swap ? [b, a, b, a] : [a, b, a, b];
    setGlobalRng(seedRng(9000 + i * 7 + a * 100 + b));
    const game = createGame({ seed: 9000 + i * 7 + a * 100 + b, level: '2', dealerSeat: 0,
      players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: seatTiers[s] })) });
    let steps = 0;
    while (game.phase === PHASE.PLAYING && steps < 2000) {
      if (game.phase === PHASE.TRIBUTE) break;
      const seat = game.currentSeat;
      const mv = decideWith(engineId, game, seat, seatTiers[seat]);
      const r = play(game, seat, mv.cards, mv.action);
      if (!r.ok) { errs++; break; }
      steps++;
      if (r.finished) break;
    }
    const w = game.result?.winnerSeat;
    const aSeatsAreEven = !swap;
    const winnerIsEven = (w === 0 || w === 2);
    if (winnerIsEven === aSeatsAreEven) aWin++; else bWin++;
  }
  console.log(`tier${a} vs tier${b}: tier${a} 胜 ${aWin}:${bWin} (${(100 * aWin / ((aWin + bWin) || 1)).toFixed(1)}%) err=${errs}`);
}

// ai.js 的 RNG 是模块级单例；对打台用 setRng 注入，这里经引擎透传。
function setGlobalRng(fn) {
  if (typeof engine.setRng === 'function') engine.setRng(fn);
}
