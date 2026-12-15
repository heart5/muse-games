// P1-1「MCTS 墙钟时间预算破坏确定性」修复回归测试（2026-12-16）
//
// 根因：mcts.js 的 resolveBudgetMs 在 GD_MCTS_TIME_BUDGET 为正数毫秒时，
//       deadline = Date.now() + budgetMs，循环里 Date.now() > deadline 即 break。
//       同 seed 在不同负载下采样世界数不同 → 结果不可复现。
// 修法：实验开关 GD_MCTS_FIXED_BUDGET（默认 0）：
//       关 = 保留 Date.now() 墙钟，逐字节等价（保护既有 400 对结论）；
//       开 = budgetMs 正数时按固定常数折算成 world×candidate 评估计数上限，
//            按计数 break（同 seed 完全可复现）。
//       setBudgetOverrideMs 管理钩子在 flag 开时仍生效。
//
// 本测试用子进程隔离 env 与可控假时钟（Date.now），互不污染。
import { test } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const ROOT = new URL('../../', import.meta.url).pathname;
const MCTS = new URL('./engines/shared/mcts.js', import.meta.url).pathname;
const ORIG = new URL('./engines/shared/__mcts_p11_orig.mjs', import.meta.url).pathname;
const RULES = new URL('./rules.js', import.meta.url).pathname;
const GAME = new URL('./game.js', import.meta.url).pathname;
const ENUM = new URL('./foundation/enumeration.js', import.meta.url).pathname;
const RNG = new URL('./foundation/rng.js', import.meta.url).pathname;

const IMPORT = (p) => JSON.stringify(p);

/**
 * 子进程内构造场景 + 跑一组 mctsRank/evalPass，输出 JSON。
 * opts: { mode:'cur'|'orig', fixed:'0'|'1'|null, budgetMs, overrideMs, clockStep }
 *  - mode=orig：加载由当前源码派生、但 resolveFixedBudgetEvals 恒返回 Infinity
 *    的副本（= 改动前的纯墙钟语义），作为逐字节等价对照。
 *  - clockStep：假时钟每次 Date.now() 前进的毫秒数；0 = 时钟不动。
 */
function run(opts = {}) {
  const { mode = 'cur', fixed = null, budgetMs = null, overrideMs = null, clockStep = 0 } = opts;
  const flags = [];
  if (fixed === null) flags.push('delete process.env.GD_MCTS_FIXED_BUDGET;');
  else flags.push(`process.env.GD_MCTS_FIXED_BUDGET = ${JSON.stringify(fixed)};`);
  if (budgetMs === null) flags.push('delete process.env.GD_MCTS_TIME_BUDGET;');
  else flags.push(`process.env.GD_MCTS_TIME_BUDGET = ${JSON.stringify(String(budgetMs))};`);

  const code = `
    let __clock = 1000;
    Date.now = () => (__clock += ${JSON.stringify(clockStep)});
    ${flags.join('\n')}
    import { buildDeck } from ${IMPORT(RULES)};
    import { PHASE } from ${IMPORT(GAME)};
    import { enumeratePlays } from ${IMPORT(ENUM)};
    import { setRng } from ${IMPORT(RNG)};
    const M = await import(${IMPORT(mode === 'orig' ? ORIG : MCTS)});
    if (${JSON.stringify(overrideMs)} !== null) M.setBudgetOverrideMs(${JSON.stringify(overrideMs)});
    const deck = buildDeck().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const hands = [[], [], [], []];
    deck.forEach((c, i) => hands[i % 4].push(c));
    const prevCard = hands[2].find(c => c.rank === '5') || hands[2][0];
    hands[2] = hands[2].filter(c => c.id !== prevCard.id);
    const game = {
      seed: 1234, level: '2', hands, history: [], discard: [],
      lastPlay: { seat: 2, cards: [prevCard], info: { type: 'single', power: 5, label: '单张' } },
      lastPlaySeat: 2, currentSeat: 0, passCount: 0,
      finished: [], finishRank: {}, phase: PHASE.PLAYING, players: [0, 1, 2, 3],
    };
    const cands = enumeratePlays(game.hands[0], game.level, game.lastPlay.info).slice(0, 3)
      .map(c => ({ cards: c.cards, info: c.info }));
    const opts = {
      seed: 777, worlds: 30, maxSteps: 12, topK: 5, brainTier: 3,
      policy: { decide: () => null, decideWithCfg: () => null, shouldYield: null },
    };
    setRng(() => 0.5); // 消除 rollout 中可能的外生随机
    const ranked = M.mctsRank(game, 0, cands.map(c => ({ ...c })), { ...opts });
    const passed = M.evalPass(game, 0, { ...opts }, ranked.sampleWorlds);
    console.log(JSON.stringify({
      scores: ranked.map(c => c.mctsScore),
      counts: ranked.map(c => c.mctsN),
      pass: passed,
      worldsUsed: ranked.worldsUsed,
    }));
  `;
  const env = { ...process.env };
  delete env.GD_MCTS_PASS_SAME_WORLD;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: ROOT, env, encoding: 'utf8',
  }).trim());
}

// 为逐字节等价对照，从当前工作树 mcts.js 派生「纯墙钟」副本：
// 仅让 resolveFixedBudgetEvals 恒返回 Infinity（= flag 关 / 改动前语义），
// 其余（makeRng / sampleWorld / rollout / payoff / P1-2 分支）共用同一份源码。
let origReady = false;
function ensureOrig() {
  if (origReady) return;
  const src = readFileSync(MCTS, 'utf8');
  const needle = 'return Math.max(1, Math.floor(budgetMs / MS_PER_EVAL));';
  assert.ok(src.includes(needle), '找到固定预算换算语句');
  const orig = src.replace(needle, 'return Infinity; // 对照：纯墙钟（改动前语义）');
  writeFileSync(ORIG, orig);
  origReady = true;
}
process.on('exit', () => { if (origReady) { try { unlinkSync(ORIG); } catch {} } });

test('P1-1 flag 关（默认）：预算语义与改动前逐字节等价（可控假时钟下）', () => {
  ensureOrig();
  // 用正向推进的假时钟模拟墙钟预算生效；当前源码 flag 关必须与原副本一致。
  for (const clockStep of [0, 1, 4]) {
    const off = run({ mode: 'cur', fixed: '0', budgetMs: 16, clockStep });
    const orig = run({ mode: 'orig', fixed: '0', budgetMs: 16, clockStep });
    assert.deepEqual(off, orig, `clockStep=${clockStep} 时 flag 关输出必须与改动前完全一致`);
  }
});

test('P1-1 flag 关（默认）：未设 GD_MCTS_TIME_BUDGET 时确定性保持（Infinity 不受影响）', () => {
  ensureOrig();
  const a = run({ mode: 'cur', fixed: '0', budgetMs: null, clockStep: 100 });
  const b = run({ mode: 'cur', fixed: '0', budgetMs: null, clockStep: 100 });
  assert.deepEqual(a, b, '默认 Infinity 预算下 flag 关两次逐字节一致');
  assert.equal(a.worldsUsed, 30, '默认预算跑满全部世界');
});

test('P1-1 flag 开：固定预算把 budgetMs 折算成确定计数，与墙钟无关', () => {
  ensureOrig();
  // budgetMs=16 → cap=floor(16/4)=4 次 world×candidate 评估。
  // 假时钟前进快慢不同，flag 开结果必须完全一致（不看时钟）。
  const a = run({ mode: 'cur', fixed: '1', budgetMs: 16, clockStep: 0 });
  const b = run({ mode: 'cur', fixed: '1', budgetMs: 16, clockStep: 100000 });
  assert.deepEqual(a, b, 'flag 开时预算按计数 break，不受假时钟推进影响');
  // 3 个候选 × world：cap=4 → 大约 1 个完整 world(3) + 1 次，worldsUsed 稳定为 2。
  assert.equal(a.worldsUsed, 2, '固定 cap=4 时采样世界数确定（ceil(4/3)=2）');
});

test('P1-1 flag 开 vs 关：墙钟负载差异在 flag 开时被消除（同 seed 可复现）', () => {
  ensureOrig();
  // flag 关：假时钟快/慢导致 break 时机不同 → 结果漂移（复现缺陷）。
  const offSlow = run({ mode: 'orig', fixed: '0', budgetMs: 16, clockStep: 1 });
  const offFast = run({ mode: 'orig', fixed: '0', budgetMs: 16, clockStep: 500 });
  assert.notDeepEqual(offSlow, offFast, 'flag 关时不同负载(时钟推进)导致结果不同——缺陷仍然存在');
  // flag 开：相同负载差异下结果一致（修复）。
  const onSlow = run({ mode: 'cur', fixed: '1', budgetMs: 16, clockStep: 1 });
  const onFast = run({ mode: 'cur', fixed: '1', budgetMs: 16, clockStep: 500 });
  assert.deepEqual(onSlow, onFast, 'flag 开时相同负载差异下结果逐字节一致——确定性修复生效');
});

test('P1-1 管理钩子 setBudgetOverrideMs 在 flag 开时仍生效', () => {
  ensureOrig();
  // env 基线 budgetMs=16 → cap=4；override=80 → cap=floor(80/4)=20，采样世界数应增加。
  const base = run({ mode: 'cur', fixed: '1', budgetMs: 16, clockStep: 0 });
  const over = run({ mode: 'cur', fixed: '1', budgetMs: 16, overrideMs: 80, clockStep: 0 });
  assert.ok(over.worldsUsed > base.worldsUsed,
    `setBudgetOverrideMs(80) 应放大固定预算（worldsUsed ${base.worldsUsed} → ${over.worldsUsed}）`);
  // 非法/清空覆盖：overrideMs=null 时回到 env 基线。
  const reset = run({ mode: 'cur', fixed: '1', budgetMs: 16, overrideMs: null, clockStep: 0 });
  assert.deepEqual(reset, base, 'overrideMs=null 时回到 env 基线预算');
});
