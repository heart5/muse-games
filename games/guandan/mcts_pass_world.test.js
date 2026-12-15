// P1-2「过 vs 出」同世界比较修复回归测试（2026-12-16）
//
// 根因：mctsRank 用 seed 采样世界评估「出」，evalPass 却用 seed ^ 0x9e3779b9
//       采样另一批世界评估「过」——在两批不同世界上比较收益，带采样噪声。
// 修法：实验开关 GD_MCTS_PASS_SAME_WORLD（默认 0）：
//       关 = evalPass 保留异或种子，逐字节等价（保护既有 400 对结论）；
//       开 = mctsRank 把本轮采样世界挂在结果上，evalPass 直接复用同批世界。
// 本测试用子进程隔离 env（mcts.js 在决策时读 env），互不污染。
import { test } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';

const ROOT = new URL('../../', import.meta.url).pathname;
const MCTS = new URL('./engines/shared/mcts.js', import.meta.url).pathname;
const ORIG = new URL('./engines/shared/__mcts_p1b2_orig.mjs', import.meta.url).pathname;
const RULES = new URL('./rules.js', import.meta.url).pathname;
const GAME = new URL('./game.js', import.meta.url).pathname;
const ENUM = new URL('./foundation/enumeration.js', import.meta.url).pathname;
const RNG = new URL('./foundation/rng.js', import.meta.url).pathname;

const IMPORT = (p) => JSON.stringify(p);

// 子进程内构造场景 + 跑一组 mctsRank/evalPass，输出 JSON。
function run(mode) {
  const code = `
    import { buildDeck } from ${IMPORT(RULES)};
    import { PHASE } from ${IMPORT(GAME)};
    import { enumeratePlays } from ${IMPORT(ENUM)};
    import { setRng } from ${IMPORT(RNG)};
    const M = await import(${IMPORT(mode === 'orig' ? ORIG : MCTS)});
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
      seed: 777, worlds: 8, maxSteps: 10, topK: 5, brainTier: 3,
      policy: { decide: () => null, decideWithCfg: () => null, shouldYield: null },
    };
    setRng(() => 0.5); // 消除 rollout 中可能的外生随机
    ${mode === 'off' ? "delete process.env.GD_MCTS_PASS_SAME_WORLD;" : ''}
    ${mode === 'on' ? "process.env.GD_MCTS_PASS_SAME_WORLD = '1';" : ''}
    const ranked = M.mctsRank(game, 0, cands.map(c => ({ ...c })), { ...opts });
    const scores = ranked.map(c => c.mctsScore);
    // evalPass：flag 开时复用 ranked 的采样世界（同批），flag 关时不传 worlds。
    const passed = M.evalPass(game, 0, { ...opts }, ranked.sampleWorlds);
    console.log(JSON.stringify({
      scores,
      pass: passed,
      worldsLen: ranked.sampleWorlds ? ranked.sampleWorlds.length : null,
      worldsUsed: ranked.worldsUsed,
    }));
  `;
  const env = { ...process.env };
  delete env.GD_MCTS_PASS_SAME_WORLD;
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: ROOT, env, encoding: 'utf8',
  }).trim());
}

// 为逐字节等价对照，从当前工作树 mcts.js 派生一份「原始算法」副本：
// 仅让 resolvePassSameWorld 恒 false，使 evalPass 回到异或种子；
// 其余（makeRng / sampleWorld / rollout / payoff ...）与主实现共用同一份源码。
let origReady = false;
function ensureOrig() {
  if (origReady) return;
  const src = readFileSync(MCTS, 'utf8');
  const needle = "function resolvePassSameWorld() {\n  return process.env.GD_MCTS_PASS_SAME_WORLD === '1';\n}";
  assert.ok(src.includes(needle), '找到 flag 读取函数');
  const orig = src.replace(needle, 'function resolvePassSameWorld() { return false; }');
  writeFileSync(ORIG, orig);
  origReady = true;
}
process.on('exit', () => { if (origReady) { try { unlinkSync(ORIG); } catch {} } });

test('P1-2 flag 关（默认）：mctsRank 评分与 evalPass 均与改动前逐字节等价', () => {
  ensureOrig();
  const off = run('off');
  const orig = run('orig');
  assert.deepEqual(off, orig, 'flag 关输出必须与原始算法完全一致');
  assert.equal(off.worldsLen, null, 'flag 关时不收集采样世界');
});

test('P1-2 flag 开：mctsRank 评分不变，只让 evalPass 复用同批世界', () => {
  ensureOrig();
  const off = run('off');
  const on = run('on');
  assert.deepEqual(on.scores, off.scores, 'flag 只影响过牌评估，不改出牌评分');
  assert.equal(on.worldsLen, on.worldsUsed, 'flag 开时采样世界数 == 实际用掉的世界数');
  assert.ok(on.worldsLen > 0, '确实采到了世界');
});

test('P1-2 flag 开：过/出在同一批世界上比较（pass 分数改变，证明口径切换）', () => {
  ensureOrig();
  const off = run('off');
  const on = run('on');
  assert.notDeepEqual(on.pass, off.pass, '复用同批世界后过牌收益应与旧异或世界不同');
  assert.equal(on.pass.n, on.worldsUsed, 'evalPass 覆盖的正是 mctsRank 用过的那批世界');
});

test('P1-2 确定性：同 seed 下 flag 开两次结果逐字节一致', () => {
  ensureOrig();
  const a = run('on');
  const b = run('on');
  assert.deepEqual(a, b, '同 seed + flag 开必须可复现');
});
