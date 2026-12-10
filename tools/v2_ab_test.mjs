// A3 归档标记（2026-12-09）：本工具为历史参考，不纳入 ab_core N1 收敛。
// 原因：单进程 __setLayers 与治理 §11.1(c) 逐决策 env 口径不同，且无 N1 末行。
// 保留供 L1-4 层级对撞历史结论复核；新实验一律走 ab_core 配对路径。
//
// v2 层级对撞测试：同一把种子下 A 配置（层全关）与 B 配置（层全开）直接对打。
// 2026-12-04 P0 修复：原版依赖 __setLayers，但 layerOn 只读 env，左右手实为同一策略
// （§24 遗留死代码）。现已让 layerOn 回读 LAYERS（env 显式 '1'/'0' 仍优先），
// 本工具改为「每步按座位设 LAYERS」+ 显式清空相关 env，保证切换真实生效。
//
// 用法: node tools/v2_ab_test.mjs [局数，默认120] [--layers compo,role]
import { createGame, play, submitTribute, aiTributeCard, PHASE } from '../games/guandan/game.js';
import { decideWith, getEngine } from '../games/guandan/engines/index.js';
import { setRng } from '../games/guandan/foundation/rng.js';

// 必须清掉 env：否则 layerOn 会以 env 为准，忽略 __setLayers
delete process.env.GD_V2_COMPO;
delete process.env.GD_V2_ROLE;
delete process.env.GD_V2_MLBEL;

const engine = getEngine('v2');
if (!engine.__setLayers) {
  console.error('✗ 引擎未导出 __setLayers，本工具无法工作');
  process.exit(1);
}

const N = Number(process.argv[2] || 120) || 120;
const li = process.argv.indexOf('--layers');
const LAYERS = li >= 0 ? String(process.argv[li + 1]).split(',') : ['compo', 'role'];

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

function applyLayers(on) {
  const o = {};
  for (const k of ['compo', 'role']) o[k] = on && LAYERS.includes(k);
  engine.__setLayers(o);
}

function runGame(seed, isBSeat) {
  setRng(seedRng(seed));
  const g = createGame({ seed, level: '2', dealerSeat: 0,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: 2 })) });
  let steps = 0;
  while (g.phase === PHASE.TRIBUTE && steps < 100) {
    const t = g.tributeTask;
    const isB = isBSeat[t.from];
    applyLayers(isB);
    let r = null;
    if (isB) r = engine.decideTribute(g, t.from);
    const card = r && r.card ? r.card : aiTributeCard(g, t.from);
    const res = submitTribute(g, t.from, card.id);
    if (!res.ok) return { err: `tribute ${res.error}` };
    steps++;
    if (res.done) break;
  }
  while (g.phase === PHASE.PLAYING && steps < 2000) {
    const seat = g.currentSeat;
    applyLayers(isBSeat[seat]);
    const mv = decideWith('v2', g, seat, 2);
    const res = play(g, seat, mv.cards, mv.action);
    if (!res.ok) return { err: `seat=${seat} ${res.error}` };
    steps++;
    if (res.finished) break;
  }
  return { winner: g.result?.winnerSeat };
}

let aWin = 0, bWin = 0, errs = 0;
for (let i = 0; i < N; i++) {
  const swap = i % 2 === 1;
  // A = 层全关，B = 层全开；奇偶局互换座位（配对镜像）
  const isBSeat = swap ? { 0: 1, 1: 0, 2: 1, 3: 0 } : { 0: 0, 1: 1, 2: 0, 3: 1 };
  const r = runGame(8000 + i * 5, isBSeat);
  if (r.err) { errs++; continue; }
  const aSeatsEven = !swap;
  const winnerEven = r.winner === 0 || r.winner === 2;
  if (winnerEven === aSeatsEven) aWin++; else bWin++;
}
const total = aWin + bWin;
console.log(`A(层关) ${aWin} : B(层开) ${bWin}  (err=${errs})  B 胜率 ${(100 * bWin / (total || 1)).toFixed(1)}%  [层: ${LAYERS.join(',')}]`);
