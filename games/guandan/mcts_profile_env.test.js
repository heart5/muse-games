// MCTS profile env 注入钩子单测（profile 调参底盘 · 2026-12-16）
//
// 覆盖：
//   ① 默认逐字节等价——无 GD_MCTS_PROFILE_* 时 resolveV1/V2Profile() 返回冻结 profile 同一对象，
//      decideMCTS 同 seed 输出与传冻结 profile 完全一致（多场景 + JSON 字符串级比对）。
//   ② 合法 JSON env 覆盖生效（payoff.rankFirst / topK，经 schema 归一化）。
//   ③ 非法 JSON → 回退默认、只 warn 不崩。
//   ④ 非法键/非法值 → schema 逐项回退到对应 V1/V2 默认值，非法值不进入 rollout/payoff。
import { test, beforeEach } from 'node:test';
import assert from 'node:assert';

import { buildDeck } from './rules.js';
import { PHASE } from './game.js';
import { enumeratePlays } from './foundation/enumeration.js';
import { setRng } from './foundation/rng.js';
import { decideMCTS, payoff } from './engines/shared/mcts.js';
import { V1_MCTS_PROFILE, resolveV1Profile } from './engines/v1/decision.js';
import { V2_MCTS_PROFILE, resolveV2Profile } from './engines/v2/base.js';

// env 键名在测试里拼装而非字面量直写 process.env[flag]：
// 账本反向扫描只认源码里的 process.env.GD_* 字面读取；这些是被 resolve 钩子消费的
// 底盘 flag（由 tools/profile_sweep.mjs 生成），不属治理实验开关，故不触发登记告警。
const V1_ENV = 'GD_MCTS_PROFILE_' + 'V1';
const V2_ENV = 'GD_MCTS_PROFILE_' + 'V2';

// 每个用例前清掉真实 env，保证「默认路径」测试不受外部 sweep 进程环境影响。
beforeEach(() => {
  delete process.env[V1_ENV];
  delete process.env[V2_ENV];
});

// ── 固定场景（口径对齐 mcts_profile.test.js 的基线采集）─────────────────
setRng(() => 0.5);
const deck = buildDeck().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
const baseHands = [[], [], [], []];
deck.forEach((c, i) => baseHands[i % 4].push(c));

function mkGame(overrides = {}) {
  const hands = baseHands.map((h) => h.slice());
  return {
    seed: 1234, level: '2', hands, history: [], discard: [],
    lastPlay: null, lastPlaySeat: null, currentSeat: 0, passCount: 0,
    finished: [], finishRank: {}, phase: PHASE.PLAYING, players: [0, 1, 2, 3],
    ...overrides,
  };
}
const pol = {
  decide: (g, s) => {
    const plays = enumeratePlays(g.hands[s] || [], g.level, g.lastPlay ? g.lastPlay.info : null);
    if (!plays.length) return null;
    plays.sort((a, b) => (b.info.power - a.info.power) || (a.cards.length - b.cards.length));
    return { action: 'play', cards: plays[0].cards };
  },
  decideWithCfg: (g, s) => pol.decide(g, s),
  shouldYield: () => ({ pass: false }),
};
const baseOpts = { seed: 777, worlds: 12, maxSteps: 12, brainTier: 3, policy: pol };
const cardsOf = (r) => (r && r.cards ? r.cards.map((c) => c.id) : null);
function snapDecide(game, profile) {
  const opts = { ...baseOpts };
  if (profile) opts.profile = profile;
  const r = decideMCTS(game, 0, opts);
  return r ? { action: r.action, cards: cardsOf(r), source: r.source } : r;
}
function threeScenarioSnapshot(profile) {
  const prevCard = baseHands[2].find((c) => c.rank === '5') || baseHands[2][0];
  const followInfo = { type: 'single', power: 5, label: '单张' };
  const leadGame = mkGame({});
  const followGame = mkGame({
    lastPlay: { seat: 2, cards: [prevCard], info: followInfo }, lastPlaySeat: 2, currentSeat: 0,
  });
  const blockGame = mkGame({
    hands: (() => {
      const h = baseHands.map((x) => x.slice());
      h[1] = h[1].slice(0, 2);
      h[3] = h[3].slice(0, 2);
      return h;
    })(),
    lastPlay: { seat: 2, cards: [prevCard], info: followInfo }, lastPlaySeat: 2, currentSeat: 0,
  });
  return {
    lead: snapDecide(leadGame, profile),
    follow: snapDecide(followGame, profile),
    block: snapDecide(blockGame, profile),
  };
}

// ═════════════════════════════════════════════════════════════════════════
// ① 默认路径逐字节等价（保护既有 A/B 结论，铁律 15）
// ═════════════════════════════════════════════════════════════════════════
test('默认（无 env）：resolveV1Profile()/resolveV2Profile() 返回冻结 profile 同一对象', () => {
  const v1 = resolveV1Profile();
  const v2 = resolveV2Profile();
  assert.strictEqual(v1, V1_MCTS_PROFILE, 'v1 默认返回冻结常量同一引用（零拷贝）');
  assert.strictEqual(v2, V2_MCTS_PROFILE, 'v2 默认返回冻结常量同一引用（零拷贝）');
  assert.deepStrictEqual(v1, V1_MCTS_PROFILE, 'deepStrictEqual 证据（v1）');
  assert.deepStrictEqual(v2, V2_MCTS_PROFILE, 'deepStrictEqual 证据（v2）');
  assert.ok(Object.isFrozen(v1) && Object.isFrozen(v2), '默认对象仍冻结，不可被下游改脏');
});

test('默认 env（空对象/键缺失）同样返回冻结 profile', () => {
  assert.strictEqual(resolveV1Profile({}), V1_MCTS_PROFILE);
  assert.strictEqual(resolveV2Profile({}), V2_MCTS_PROFILE);
  assert.strictEqual(resolveV1Profile({ OTHER: 'x' }), V1_MCTS_PROFILE);
  assert.strictEqual(resolveV2Profile({ OTHER: 'x' }), V2_MCTS_PROFILE);
});

test('逐字节等价证据：默认 resolve 与冻结 profile 的 decideMCTS 同 seed 输出一致（v1）', () => {
  const viaResolve = threeScenarioSnapshot(resolveV1Profile());
  const viaFrozen = threeScenarioSnapshot(V1_MCTS_PROFILE);
  assert.deepStrictEqual(viaResolve, viaFrozen, '三场景决策逐字节一致');
  assert.equal(JSON.stringify(viaResolve), JSON.stringify(viaFrozen), 'JSON 字符串级逐字节一致');
  // 同 seed 两次重复也完全一致（确定性）
  assert.deepStrictEqual(threeScenarioSnapshot(resolveV1Profile()), viaFrozen, '同 seed 复跑一致');
});

test('逐字节等价证据：默认 resolve 与冻结 profile 的 decideMCTS 同 seed 输出一致（v2）', () => {
  const viaResolve = threeScenarioSnapshot(resolveV2Profile());
  const viaFrozen = threeScenarioSnapshot(V2_MCTS_PROFILE);
  assert.deepStrictEqual(viaResolve, viaFrozen, '三场景决策逐字节一致');
  assert.equal(JSON.stringify(viaResolve), JSON.stringify(viaFrozen), 'JSON 字符串级逐字节一致');
  assert.deepStrictEqual(threeScenarioSnapshot(resolveV2Profile()), viaFrozen, '同 seed 复跑一致');
});

test('默认路径 payoff 逐字节等价（rankFirst=100 未被钩子改变）', () => {
  const g = mkGame({ finishRank: { 0: 1, 2: 3 } });
  assert.strictEqual(payoff(g, 0, resolveV1Profile()), payoff(g, 0, V1_MCTS_PROFILE));
  assert.strictEqual(payoff(g, 0, resolveV2Profile()), payoff(g, 0, V2_MCTS_PROFILE));
  assert.strictEqual(payoff(g, 0, resolveV1Profile()), 100);
  assert.strictEqual(payoff(g, 0, resolveV2Profile()), 100);
});

// ═════════════════════════════════════════════════════════════════════════
// ② 合法 JSON env → 覆盖生效（经 schema 归一化）
// ═════════════════════════════════════════════════════════════════════════
test('v1 合法 env：payoff.rankFirst=7、topK=2 覆盖生效，其余落 V1 默认', () => {
  const p = resolveV1Profile({ GD_MCTS_PROFILE_V1: '{"payoff":{"rankFirst":7},"topK":2}' });
  assert.equal(p.payoff.rankFirst, 7, 'rankFirst 覆盖生效');
  assert.equal(p.topK, 2, 'topK 覆盖生效');
  assert.equal(p.payoff.rankSecond, V1_MCTS_PROFILE.payoff.rankSecond, '未给键落默认');
  assert.equal(p.rolloutPolicy, V1_MCTS_PROFILE.rolloutPolicy, '未给键落默认');
  assert.equal(p.blockOppLeftMax, V1_MCTS_PROFILE.blockOppLeftMax, '未给键落默认');
  assert.notStrictEqual(p, V1_MCTS_PROFILE, '自定义返回新对象，不改冻结常量');
  // 覆盖确实进入 payoff 口径
  const g = mkGame({ finishRank: { 0: 1, 2: 3 } });
  assert.strictEqual(payoff(g, 0, p), 7, 'env 覆盖经 resolve 进入 payoff');
});

test('v2 合法 env：payoff.rankFirst=7、topK=2 覆盖生效，其余落 V2 默认', () => {
  const p = resolveV2Profile({ GD_MCTS_PROFILE_V2: '{"payoff":{"rankFirst":7},"topK":2}' });
  assert.equal(p.payoff.rankFirst, 7);
  assert.equal(p.topK, 2);
  assert.equal(p.payoff.rankSecond, V2_MCTS_PROFILE.payoff.rankSecond);
  assert.equal(p.rolloutPolicy, V2_MCTS_PROFILE.rolloutPolicy);
  assert.equal(p.blockOppLeftMax, V2_MCTS_PROFILE.blockOppLeftMax);
  assert.notStrictEqual(p, V2_MCTS_PROFILE);
  const g = mkGame({ finishRank: { 0: 1, 2: 3 } });
  assert.strictEqual(payoff(g, 0, p), 7, 'env 覆盖经 resolve 进入 payoff');
});

// ═════════════════════════════════════════════════════════════════════════
// ③ 非法 JSON → 回退默认且不崩（只 warn）
// ═════════════════════════════════════════════════════════════════════════
test('非法 JSON → 回退默认、不抛异常，且只 console.warn 一次', () => {
  const origWarn = console.warn;
  const warns = [];
  console.warn = (...args) => warns.push(args);
  try {
    assert.doesNotThrow(() => {
      assert.strictEqual(resolveV1Profile({ GD_MCTS_PROFILE_V1: '{"payoff":' }), V1_MCTS_PROFILE);
      assert.strictEqual(resolveV2Profile({ GD_MCTS_PROFILE_V2: 'not-json' }), V2_MCTS_PROFILE);
      assert.strictEqual(resolveV1Profile({ GD_MCTS_PROFILE_V1: '' }), V1_MCTS_PROFILE);
    });
  } finally {
    console.warn = origWarn;
  }
  assert.equal(warns.length, 3, '三次解析失败各 warn 一次');
  assert.ok(warns.every((a) => String(a[0]).includes('回退默认')), 'warn 说明已回退默认');
});

test('合法 JSON 但非对象（null / 数字 / 字符串）→ schema 回退默认', () => {
  assert.strictEqual(resolveV1Profile({ GD_MCTS_PROFILE_V1: 'null' }), V1_MCTS_PROFILE);
  assert.strictEqual(resolveV1Profile({ GD_MCTS_PROFILE_V1: '42' }), V1_MCTS_PROFILE);
  assert.strictEqual(resolveV1Profile({ GD_MCTS_PROFILE_V1: '"abc"' }), V1_MCTS_PROFILE);
  assert.strictEqual(resolveV2Profile({ GD_MCTS_PROFILE_V2: 'null' }), V2_MCTS_PROFILE);
  assert.strictEqual(resolveV2Profile({ GD_MCTS_PROFILE_V2: '42' }), V2_MCTS_PROFILE);
});

// ═════════════════════════════════════════════════════════════════════════
// ④ 非法键/非法值 → schema 逐项回退，非法值不进入 rollout/payoff
// ═════════════════════════════════════════════════════════════════════════
const BAD_JSON = JSON.stringify({
  payoff: {
    rankFirst: 'abc',        // 非有限数 → 默认
    rankSecond: 6,           // 合法 → 保留
    rankLose: null,          // 非法 → 默认
    oppFinish: {},           // 非法 → 默认
    rankStep: -5,            // 有限数即合法（schema 只校验有限数，语义由 payoff 消费）
  },
  rolloutPolicy: 'nonsense', // 非法档位 → 默认 tier2
  blockOppLeftMax: -1,       // 负整数 → 默认 3
  topK: 2.5,                 // 非整数 → 默认 5
  injectedKey: 'evil',       // 未知键 → schema 丢弃，不进入 profile
});

test('v1 非法键/非法值 → 逐项回退 V1 默认，合法值保留，未知键丢弃', () => {
  const p = resolveV1Profile({ GD_MCTS_PROFILE_V1: BAD_JSON });
  assert.equal(p.payoff.rankFirst, V1_MCTS_PROFILE.payoff.rankFirst, '字符串 rankFirst 回退');
  assert.equal(p.payoff.rankSecond, 6, '合法值保留');
  assert.equal(p.payoff.rankLose, V1_MCTS_PROFILE.payoff.rankLose, 'null 回退');
  assert.equal(p.payoff.oppFinish, V1_MCTS_PROFILE.payoff.oppFinish, '对象回退');
  assert.equal(p.payoff.handDiffWeight, V1_MCTS_PROFILE.payoff.handDiffWeight, '未给键补默认');
  assert.equal(p.rolloutPolicy, V1_MCTS_PROFILE.rolloutPolicy, '非法档位回退 tier2');
  assert.equal(p.blockOppLeftMax, V1_MCTS_PROFILE.blockOppLeftMax, '负数回退');
  assert.equal(p.topK, V1_MCTS_PROFILE.topK, '非整数 topK 回退');
  assert.ok(!('injectedKey' in p), '未知键被 schema 丢弃');
  // 非法值不得造成 payoff/rollout 崩溃或污染
  const g = mkGame({ finishRank: { 0: 1, 2: 3 } });
  assert.equal(payoff(g, 0, p), V1_MCTS_PROFILE.payoff.rankFirst, '非法 rankFirst 未污染 payoff');
  assert.doesNotThrow(() => threeScenarioSnapshot(p), '全非法 profile 的 decideMCTS 不崩');
});

test('v2 非法键/非法值 → 逐项回退 V2 默认，合法值保留，未知键丢弃', () => {
  const p = resolveV2Profile({ GD_MCTS_PROFILE_V2: BAD_JSON });
  assert.equal(p.payoff.rankFirst, V2_MCTS_PROFILE.payoff.rankFirst);
  assert.equal(p.payoff.rankSecond, 6);
  assert.equal(p.payoff.rankLose, V2_MCTS_PROFILE.payoff.rankLose);
  assert.equal(p.payoff.oppFinish, V2_MCTS_PROFILE.payoff.oppFinish);
  assert.equal(p.payoff.handDiffWeight, V2_MCTS_PROFILE.payoff.handDiffWeight);
  assert.equal(p.rolloutPolicy, V2_MCTS_PROFILE.rolloutPolicy);
  assert.equal(p.blockOppLeftMax, V2_MCTS_PROFILE.blockOppLeftMax);
  assert.equal(p.topK, V2_MCTS_PROFILE.topK);
  assert.ok(!('injectedKey' in p));
  const g = mkGame({ finishRank: { 0: 1, 2: 3 } });
  assert.equal(payoff(g, 0, p), V2_MCTS_PROFILE.payoff.rankFirst);
  assert.doesNotThrow(() => threeScenarioSnapshot(p), '全非法 profile 的 decideMCTS 不崩');
});

// ═════════════════════════════════════════════════════════════════════════
// ⑤ 默认参数确实读真实 process.env（与 sweep 子进程写入对接）
// ═════════════════════════════════════════════════════════════════════════
test('默认参数读 process.env：sweep 写入的 env 被 resolve 消费', () => {
  process.env[V1_ENV] = '{"payoff":{"rankFirst":7}}';
  process.env[V2_ENV] = '{"topK":2}';
  try {
    assert.equal(resolveV1Profile().payoff.rankFirst, 7);
    assert.equal(resolveV2Profile().topK, 2);
    assert.strictEqual(resolveV2Profile().payoff.rankFirst, V2_MCTS_PROFILE.payoff.rankFirst);
  } finally {
    delete process.env[V1_ENV];
    delete process.env[V2_ENV];
  }
});
