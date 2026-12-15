// L1 信念层重构回归测试（2026-12-15）
// 核心不变式：每个非 owner 家的每个粒子张数 == 该家真实剩余手牌张数。
// 信念只是 L1 辅助信号——降级路径必须可观测，绝不打断决策。
import { test } from 'node:test';
import assert from 'node:assert';
import { buildDeck } from './rules.js';
import { identify } from './identify.js';
import { createGame, play, PHASE } from './game.js';
import {
  createBelief, updateBelief, makeBeliefWorld, sampleWorldFromBelief,
  probOpponentCanBeat, BELIEF_STATS, resetBeliefStats,
} from './foundation/belief.js';
import {
  getBeliefNullRate, sampleWorld,
} from './engines/shared/mcts.js';
import { setRng } from './foundation/rng.js';

// ── 工具 ─────────────────────────────────────────────────────

function handOf(ids) {
  const byId = new Map(buildDeck().map((c) => [c.id, c]));
  return ids.map((id) => {
    const c = byId.get(id);
    if (!c) throw new Error(`no card ${id}`);
    return c;
  });
}
const c = (suit, rank, dup = 0) => `${suit}${rank}_${dup}`;

function fakeGame(owner = 0) {
  const deck = buildDeck();
  const hands = [[], [], [], []];
  for (let i = 0; i < deck.length; i++) hands[i % 4].push(deck[i]);
  return {
    seed: 1, level: '2', hands, history: [], discard: [],
    lastPlay: null, lastPlaySeat: null, phase: PHASE.PLAYING,
    currentSeat: owner,
  };
}

function particleCount(p) {
  let n = 0;
  for (let i = 0; i < p.cnt.length; i++) n += p.cnt[i];
  return n;
}

function assertConserved(game, belief, ctx) {
  for (const s of [1, 2, 3]) {
    const st = belief.seats[s];
    assert.ok(st && st.particles.length > 0, `${ctx}: seat ${s} has particles`);
    const real = game.hands[s].length;
    for (let i = 0; i < st.particles.length; i++) {
      const n = particleCount(st.particles[i]);
      assert.equal(n, real, `${ctx}: seat ${s} particle ${i} count ${n} != real ${real}`);
    }
  }
}

// ── 不变式：owner 出牌后各家粒子张数不变 ──────────────────────

test('守恒：owner 出牌后，其他家粒子张数保持不变（这些牌已在其他家粒子的初始化池外）', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 7 });
  assertConserved(game, b, 'init');
  const before = [1, 2, 3].map((s) => b.seats[s].particles.map(particleCount));
  const cards = game.hands[0].slice(0, 3);
  game.hands[0] = game.hands[0].slice(3);
  game.history.push({ seat: 0, action: 'play', cards, seq: 0, info: identify(cards, game.level) });
  updateBelief(b, game, { seat: 0, action: 'play', cards, info: identify(cards, game.level) });
  assertConserved(game, b, 'after owner play');
  const after = [1, 2, 3].map((s) => b.seats[s].particles.map(particleCount));
  assert.deepEqual(after, before, 'owner 出牌不改变其他家粒子的张数');
});

// ── 不变式：其他家出牌后自身粒子减张数，其他家不变 ──────────────

test('守恒：其他家出牌后，出牌家粒子减相应张数，其他家不变', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 11 });
  const before = [1, 2, 3].map((s) => b.seats[s].particles.map(particleCount));
  const seat = 2;
  const cards = game.hands[seat].slice(0, 2);
  game.hands[seat] = game.hands[seat].filter((x) => !cards.some((y) => y.id === x.id));
  game.history.push({ seat, action: 'play', cards, seq: 0, info: identify(cards, game.level) });
  updateBelief(b, game, { seat, action: 'play', cards, info: identify(cards, game.level) });
  assertConserved(game, b, 'after other play');
  const after = [1, 2, 3].map((s) => b.seats[s].particles.map(particleCount));
  assert.deepEqual(after[0], before[0]);   // seat 1（其他家）不变
  for (let i = 0; i < after[2].length; i++) assert.equal(after[2][i], before[2][i]); // seat 3（其他家）不变
  for (let i = 0; i < after[1].length; i++) assert.equal(after[1][i], before[1][i] - cards.length); // seat 2（出牌家）减张数
});

// ── 硬约束：出牌不在粒子里时权重衰减但张数不变 ─────────────────

test('守恒：出牌与粒子冲突时只降权不扣张数，张数不变式保持', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 13 });
  assertConserved(game, b, 'init');
  // 强制用一副不在粒子里的牌测试（这里用一张已出掉的牌模拟冲突）
  const card = game.hands[2][0];
  const ghost = { ...card, id: 'ghost_x' };
  game.hands[2] = game.hands[2].filter((x) => x.id !== card.id);
  game.history.push({ seat: 2, action: 'play', cards: [ghost], seq: 0, info: identify([ghost], game.level) });
  updateBelief(b, game, { seat: 2, action: 'play', cards: [ghost], info: identify([ghost], game.level) });
  assertConserved(game, b, 'after conflicting play');
});

// ── 降采样：poolCnt 随出牌更新 ────────────────────────────────

test('poolCnt：其他家出牌后 belief.poolCnt 应减少相应张数', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 17 });
  const bucketSum = (cnt) => cnt.reduce((a, x) => a + x, 0);
  const before = bucketSum(b.poolCnt);
  const seat = 3;
  const cards = game.hands[seat].slice(0, 2);
  game.hands[seat] = game.hands[seat].filter((x) => !cards.some((y) => y.id === x.id));
  game.history.push({ seat, action: 'play', cards, seq: 0, info: identify(cards, game.level) });
  updateBelief(b, game, { seat, action: 'play', cards, info: identify(cards, game.level) });
  const after = bucketSum(b.poolCnt);
  assert.equal(after, before - cards.length, 'poolCnt 应随出牌减少');
});

test('poolCnt：owner 出牌不改变未知池（owner 的牌本就在池外）', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 19 });
  const before = b.poolCnt.reduce((a, x) => a + x, 0);
  const cards = game.hands[0].slice(0, 2);
  game.hands[0] = game.hands[0].slice(2);
  game.history.push({ seat: 0, action: 'play', cards, seq: 0, info: identify(cards, game.level) });
  updateBelief(b, game, { seat: 0, action: 'play', cards, info: identify(cards, game.level) });
  assert.equal(b.poolCnt.reduce((a, x) => a + x, 0), before);
});

// ── 首调不重复扣牌 ───────────────────────────────────────────

test('首次同步：从已有历史的局面建信念，不应重复扣掉最后一手', () => {
  const game = fakeGame(0);
  // 手动制造 2 手历史：座位1 出一张，座位2 出一张
  const a = game.hands[1].slice(0, 1);
  const b2 = game.hands[2].slice(0, 1);
  game.hands[1] = game.hands[1].slice(1);
  game.hands[2] = game.hands[2].slice(1);
  game.history.push({ seat: 1, action: 'play', cards: a, seq: 0, info: identify(a, game.level) });
  game.history.push({ seat: 2, action: 'play', cards: b2, seq: 1, info: identify(b2, game.level) });
  const belief = createBelief(game, 0, { seed: 23 });
  // createBelief 从 history 扣除了所有已出牌，故所有粒子应直接对齐真实张数
  assertConserved(game, belief, 'createBelief from mid-game history');
  assert.equal(belief.poolCnt.reduce((x, y) => x + y, 0),
    108 - game.hands[0].length - a.length - b2.length);
});

// ── 软似然：pass 用当时牌面 ───────────────────────────────────

test('pass 软似然：prevInfo 来自该 pass 当时的牌面快照而非当前 lastPlay', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 29 });
  const st = b.seats[1];
  // 把某粒子改成「只有小牌」，测得它对「大牌压小牌」的能压概率
  const infoNow = { type: 'single', power: 14, size: 1 };  // 当前 lastPlay 是大牌
  const infoThen = { type: 'single', power: 1, size: 1 };  // pass 当时是小牌
  // 直接构造：seed 不变，分别喂两种 prevInfo，比较权重变化方向
  const weightBefore = st.particles.map((p) => p.w);
  // 用一个不会扣张数的 pass 动作
  updateBelief(b, game, { seat: 1, action: 'pass', prevInfo: infoThen, infoAtPass: infoThen });
  const wThen = st.particles.map((p) => p.w);
  // 重置权重
  st.particles.forEach((p, i) => { p.w = weightBefore[i]; });
  b.degraded = false;
  updateBelief(b, game, { seat: 1, action: 'pass', prevInfo: infoNow, infoAtPass: infoNow });
  const wNow = st.particles.map((p) => p.w);
  let diff = 0;
  for (let i = 0; i < wThen.length; i++) if (Math.abs(wThen[i] - wNow[i]) > 1e-9) diff++;
  assert.ok(diff > 0, '不同 prevInfo 应产生不同的软似然权重');
});

// ── 降级可观测 ───────────────────────────────────────────────

test('降级可观测：beliefWorld 返回 null 时 BELIEF_STATS.nullSamples 递增', () => {
  resetBeliefStats();
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 31 });
  // 制造信念不可用：degraded 后采样必返回 null
  b.degraded = true;
  const bw = makeBeliefWorld(b, game, 0);
  assert.equal(bw, null, 'degraded 信念不应创建 world');
  // 直接调 sampleWorldFromBelief 验证 null 计数需走 makeBeliefWorld 的包装；
  // 改为：先建 world，再置 degraded，使包装计数生效。
  b.degraded = false;
  const bw2 = makeBeliefWorld(b, game, 0);
  assert.ok(bw2);
  b.degraded = true;
  const before = BELIEF_STATS.nullSamples;
  const w = bw2();
  assert.equal(w, null, 'degraded 后采样应返回 null');
  assert.equal(BELIEF_STATS.nullSamples, before + 1, 'null 采样必须被计数');
  assert.equal(BELIEF_STATS.totalSamples, 1);
});

test('降级可观测：mcts sampleWorld 回退均匀采样时计数可读取', () => {
  resetBeliefStats();
  const game = fakeGame(0);
  const n0 = BELIEF_STATS.fallbacks;
  const rng = setRng ? null : null; // 避免依赖全局 rng
  const localRng = (() => { let a = 12345; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
  const world = sampleWorld(game, 0, localRng, { beliefWorld: () => null });
  assert.ok(world, '回退后仍返回一个世界');
  assert.equal(BELIEF_STATS.fallbacks, n0 + 1, '回退必须被计数');
  // null 率可从 belief 计数器读取（本用例直接提供的 beliefWorld 非 makeBeliefWorld
  // 包装，故 totalSamples 不增；用 fallbacks 作为回退次数即可）
  assert.equal(getBeliefNullRate(), 0);
});

test('信念降级（degraded）时查询返回中性且不打断决策', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 37 });
  b.degraded = true;
  assert.equal(probOpponentCanBeat(b, 1, game.hands[1].slice(0, 1), '2'), 0.5);
  assert.equal(makeBeliefWorld(b, game, 0), null);
});

// ── sampleWorldFromBelief 采样世界张数对齐 ─────────────────────

test('采样世界：成功采样时每家张数 == 真实剩余张数', () => {
  const game = fakeGame(0);
  const b = createBelief(game, 0, { seed: 41 });
  const poolFn = () => {
    const gone = new Set();
    for (const h of game.history || []) if (h?.action === 'play' && Array.isArray(h.cards)) for (const x of h.cards) gone.add(x.id);
    const mine = new Set(game.hands[0].map((x) => x.id));
    return buildDeck().filter((x) => !gone.has(x.id) && !mine.has(x.id));
  };
  const bw = () => sampleWorldFromBelief(b, poolFn, 0);
  for (let k = 0; k < 20; k++) {
    const w = bw();
    assert.ok(w, `sample ${k} should succeed`);
    for (const s of [1, 2, 3]) assert.equal(w.hands[s].length, game.hands[s].length, `seat ${s} count`);
  }
});
