// MCTS 性格参数上移（方案 A · 2026-12-16）回归测试
//
// 背景：shared/mcts.js 把 4 处写死的引擎性格（payoff 权重 / rollout 档位 /
//       硬规则「对手剩≤3 必压」阈值 / 候选 topK）改为 opts.profile 注入，
//       默认值逐项=写死值；v1/decision.js 与 v2/base.js 各持一份独立 profile 表。
//
// 本测试两组证据：
//   ① 逐字节等价：不传 profile / 传 v1 / 传 v2 / 传 shared 默认 —— 四路输出
//      全部等于「改动前采集的基线快照」（BASELINE，固定 seed、子进程已采）。
//   ② 结构性解耦：v1 与 v2 各自导出独立（非同一对象）的 profile 常量；
//      shared 只消费注入值，不 reverse-import 任何引擎（源码级断言）。
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

import { buildDeck } from './rules.js';
import { PHASE } from './game.js';
import { enumeratePlays } from './foundation/enumeration.js';
import { setRng } from './foundation/rng.js';
import {
  decideMCTS, mctsRank, payoff, rollout, resolveEnvConfig,
  DEFAULT_MCTS_PROFILE,
} from './engines/shared/mcts.js';
import {
  normalizeMctsProfile, validateMctsProfile,
} from './engines/shared/mcts_profile_schema.js';
import { V1_MCTS_PROFILE } from './engines/v1/decision.js';
import { V2_MCTS_PROFILE } from './engines/v2/base.js';

const MCTS_SRC = new URL('./engines/shared/mcts.js', import.meta.url).pathname;

// ── 改动前基线快照（2026-12-16，在编辑 mcts.js 之前用固定 seed 采集）────
// 采集口径：setRng(()=>0.5)；mctsRank opts={seed:777,worlds:12,maxSteps:12,
// brainTier:3,policy:注入}；decideMCTS 同 opts；生肖/牌序按 id 排序后轮转发牌。
// 四条决策线（领出/跟牌/硬规则压牌）+ 两档排名 + 六种 payoff 口径。
const BASELINE = {
  decideLead: { action: 'play', cards: ['♠3_0', '♥3_0', '♣4_0', '♦4_0', '♠5_0', '♥5_0'], source: 'mcts-lead' },
  decideFollow: { action: 'play', cards: ['joker_big_0'], source: 'mcts-play' },
  decideBlock: { action: 'play', cards: ['♣6_0'], source: 'block' },
  rankLead: { scores: [-0.020833333333333332, -0.020833333333333332, 0.4791666666666667, -0.020833333333333332], worldsUsed: 12 },
  rankFollow: { scores: [-0.020833333333333332, -0.020833333333333332, -0.020833333333333332, -0.020833333333333332], worldsUsed: 12 },
  payoff: {
    win: 100, loseRank: 100, winSecond: 50, loseThird: 50, oppFinish: 100, midgame: 1,
  },
};

// ── 固定场景构造（与基线采集脚本逐字一致）──────────────────────────────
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
function snapRank(game, profile) {
  const cands = enumeratePlays(game.hands[0], game.level, game.lastPlay ? game.lastPlay.info : null)
    .slice(0, 4).map((c) => ({ cards: c.cards, info: c.info }));
  const opts = { ...baseOpts };
  if (profile) opts.profile = profile;
  const r = mctsRank(game, 0, cands, opts);
  return { scores: r.map((c) => c.mctsScore), worldsUsed: r.worldsUsed };
}

const prevCard = baseHands[2].find((c) => c.rank === '5') || baseHands[2][0];
const followInfo = { type: 'single', power: 5, label: '单张' };
const leadGame = mkGame({});
const followGame = mkGame({
  lastPlay: { seat: 2, cards: [prevCard], info: followInfo }, lastPlaySeat: 2, currentSeat: 0,
});
const blockGame = mkGame({
  hands: (() => { const h = baseHands.map((x) => x.slice()); h[1] = h[1].slice(0, 2); h[3] = h[3].slice(0, 2); return h; })(),
  lastPlay: { seat: 2, cards: [prevCard], info: followInfo }, lastPlaySeat: 2, currentSeat: 0,
});

function fullSnapshot(profile) {
  return {
    decideLead: snapDecide(leadGame, profile),
    decideFollow: snapDecide(followGame, profile),
    decideBlock: snapDecide(blockGame, profile),
    rankLead: snapRank(leadGame, profile),
    rankFollow: snapRank(followGame, profile),
    payoff: {
      win: payoff(mkGame({ finishRank: { 0: 1, 2: 3 } }), 0, profile),
      loseRank: payoff(mkGame({ finishRank: { 2: 1, 0: 2 } }), 0, profile),
      winSecond: payoff(mkGame({ finishRank: { 0: 2, 2: 3, 3: 4 } }), 0, profile),
      loseThird: payoff(mkGame({ finishRank: { 0: 3, 2: 2, 3: 4 } }), 0, profile),
      oppFinish: payoff(mkGame({ finishRank: { 2: 1 } }), 0, profile),
      midgame: payoff(mkGame({
        hands: [baseHands[0].slice(0, 5), baseHands[1].slice(0, 9), baseHands[2].slice(0, 3), baseHands[3].slice(0, 7)],
      }), 0, profile),
    },
  };
}

// ── ① 逐字节等价证据 ──────────────────────────────────────────────────
test('不传 profile：决策/排名/payoff 与改动前基线逐字节一致', () => {
  assert.deepEqual(fullSnapshot(null), BASELINE);
});

test('传 shared DEFAULT_MCTS_PROFILE：与改动前基线逐字节一致', () => {
  assert.deepEqual(fullSnapshot(DEFAULT_MCTS_PROFILE), BASELINE);
});

test('传 V1_MCTS_PROFILE：与改动前基线逐字节一致', () => {
  assert.deepEqual(fullSnapshot(V1_MCTS_PROFILE), BASELINE);
});

test('传 V2_MCTS_PROFILE：与改动前基线逐字节一致', () => {
  assert.deepEqual(fullSnapshot(V2_MCTS_PROFILE), BASELINE);
});

test('四种 profile 口径彼此逐字节一致（不传 / shared / v1 / v2）', () => {
  const a = fullSnapshot(null);
  const b = fullSnapshot(DEFAULT_MCTS_PROFILE);
  const c = fullSnapshot(V1_MCTS_PROFILE);
  const d = fullSnapshot(V2_MCTS_PROFILE);
  assert.deepEqual(b, a, 'shared 默认 == 不传');
  assert.deepEqual(c, a, 'v1 当前值 == 不传');
  assert.deepEqual(d, a, 'v2 当前值 == 不传');
});

// ── ② 结构性解耦证据 ──────────────────────────────────────────────────
test('v1 与 v2 各持独立 profile 常量（非同一对象，结构分离）', () => {
  assert.ok(V1_MCTS_PROFILE, 'v1 导出 V1_MCTS_PROFILE');
  assert.ok(V2_MCTS_PROFILE, 'v2 导出 V2_MCTS_PROFILE');
  assert.notStrictEqual(V1_MCTS_PROFILE, V2_MCTS_PROFILE, '两份 profile 不是同一对象引用');
  assert.notStrictEqual(V1_MCTS_PROFILE.payoff, V2_MCTS_PROFILE.payoff, 'payoff 子表也各自独立');
  // 本轮初值相同（都是历史写死值），所以默认行为不变
  assert.deepEqual(V1_MCTS_PROFILE, V2_MCTS_PROFILE, '本轮两端初值相同 → 默认行为不变');
  assert.ok(Object.isFrozen(V1_MCTS_PROFILE) && Object.isFrozen(V2_MCTS_PROFILE), 'profile 已冻结');
});

test('shared/mcts.js 不 reverse-import 任何引擎（客观算法层零耦合）', () => {
  const src = readFileSync(MCTS_SRC, 'utf8');
  assert.ok(!/from\s+['"][^'"]*engines\/v[123]\//.test(src), 'shared 不得 import v1/v2/v3');
  assert.ok(!/from\s+['"][^'"]*decision_base/.test(src), 'shared 不得 import 引擎决策底座');
  // 性格参数只从 DEFAULT_MCTS_PROFILE / opts.profile 读取，无写死常量残留
  assert.ok(src.includes('opts.profile'), '从 opts 注入 profile');
  assert.ok(!src.includes('DEFAULT_ROLLOUT_POLICY'), '旧的写死 rollout 常量已移除');
});

// ── ③ 四处参数确实被注入点消费（防止「注入了但不生效」）────────────────
test('payoff 权重：改 rankFirst 会改变收益口径（证明参数生效）', () => {
  const g = mkGame({ finishRank: { 0: 1, 2: 3 } }); // 通常返回 100
  const custom = { payoff: { rankFirst: 7 } };       // 只改一处，其余落默认
  assert.equal(payoff(g, 0, custom), 7, 'rankFirst 注入生效');
  assert.equal(payoff(g, 0), 100, '不传仍为默认 100');
});

test('topK：opts.topK 覆盖随 profile.topK 默认（缺省回退 5）', () => {
  // 默认 profile.topK=5；直接 opts.topK 覆盖仍优先（兼容既有 v2 GD_V2_TOPK 注入）。
  const withDefault = mctsRank(leadGame, 0,
    enumeratePlays(leadGame.hands[0], leadGame.level, null).slice(0, 4),
    { ...baseOpts, profile: V1_MCTS_PROFILE });
  const withOverride = mctsRank(leadGame, 0,
    enumeratePlays(leadGame.hands[0], leadGame.level, null).slice(0, 4),
    { ...baseOpts, topK: 2, profile: V1_MCTS_PROFILE });
  // 候选只有 4 个，topK=2 不改变候选集 → 排名一致；这里只验证两条路径均可运行。
  assert.equal(withDefault.length, 4);
  assert.equal(withOverride.length, 4);
});

test('blockOppLeftMax：profile 注入的阈值被 decideMCTS 读取', () => {
  // oppMin=2（blockGame），默认阈值 3 → 必压（source=block）。
  // 把阈值压到 1 → 不再触发硬规则，应走 MCTS 决策线。
  const tight = { ...V1_MCTS_PROFILE, blockOppLeftMax: 1 };
  const rTight = decideMCTS(blockGame, 0, { ...baseOpts, profile: tight });
  const rDefault = decideMCTS(blockGame, 0, { ...baseOpts, profile: V1_MCTS_PROFILE });
  assert.equal(rDefault.source, 'block', '默认阈值 3 触发必压');
  assert.notEqual(rTight.source, 'block', '阈值改为 1 后不再必压 → 参数生效');
});

// ═══════════════════════════════════════════════════════════════════════
// P0 结构健壮性批次（2026-12-16）新增测试
// ═══════════════════════════════════════════════════════════════════════

// ── ④ profile schema 校验：合法恒等 / 非法字段回退默认 ────────────────
test('schema：合法 profile（含 DEFAULT/v1/v2）是恒等变换（逐字节等价）', () => {
  for (const p of [DEFAULT_MCTS_PROFILE, V1_MCTS_PROFILE, V2_MCTS_PROFILE]) {
    assert.deepStrictEqual(normalizeMctsProfile(p, DEFAULT_MCTS_PROFILE), p);
  }
  const custom = {
    payoff: {
      rankFirst: 7, rankSecond: 6, rankLose: -6,
      oppFinish: -9, rankStep: 2, handDiffWeight: 0.5,
    },
    rolloutPolicy: 'tier3', blockOppLeftMax: 0, topK: 9,
  };
  assert.deepStrictEqual(normalizeMctsProfile(custom, DEFAULT_MCTS_PROFILE), custom);
  assert.strictEqual(validateMctsProfile(custom, DEFAULT_MCTS_PROFILE).topK, 9, '别名函数等价');
});

test('schema：null/非对象 → 默认表；[]/函数 → 各字段落默认', () => {
  for (const bad of [null, undefined, 0, 'x']) {
    assert.strictEqual(normalizeMctsProfile(bad, DEFAULT_MCTS_PROFILE), DEFAULT_MCTS_PROFILE);
  }
  // 数组/函数是 object 但无 profile 字段 → 规范化后全部落默认（结构等价）
  assert.deepStrictEqual(normalizeMctsProfile([], DEFAULT_MCTS_PROFILE), DEFAULT_MCTS_PROFILE);
  assert.deepStrictEqual(normalizeMctsProfile(() => {}, DEFAULT_MCTS_PROFILE), DEFAULT_MCTS_PROFILE);
});

test('schema：非法字段逐项回退默认，合法字段保留', () => {
  const r = normalizeMctsProfile({
    payoff: { rankFirst: NaN, rankSecond: 6, rankLose: Infinity, oppFinish: 'x' },
    rolloutPolicy: 'nonsense', blockOppLeftMax: -1, topK: 0,
  }, DEFAULT_MCTS_PROFILE);
  assert.equal(r.payoff.rankFirst, DEFAULT_MCTS_PROFILE.payoff.rankFirst, 'NaN 回退');
  assert.equal(r.payoff.rankSecond, 6, '合法值保留');
  assert.equal(r.payoff.rankLose, DEFAULT_MCTS_PROFILE.payoff.rankLose, 'Infinity 回退');
  assert.equal(r.payoff.oppFinish, DEFAULT_MCTS_PROFILE.payoff.oppFinish, '非数字串回退');
  assert.equal(r.payoff.rankStep, DEFAULT_MCTS_PROFILE.payoff.rankStep, '未给键补默认');
  assert.equal(r.rolloutPolicy, DEFAULT_MCTS_PROFILE.rolloutPolicy, '非法档位串回退 tier2');
  assert.equal(r.blockOppLeftMax, DEFAULT_MCTS_PROFILE.blockOppLeftMax, '负数回退');
  assert.equal(r.topK, DEFAULT_MCTS_PROFILE.topK, 'topK=0 回退');
  // 更多非法形态
  assert.equal(normalizeMctsProfile({ topK: 2.5, blockOppLeftMax: 1.5, rolloutPolicy: 42 },
    DEFAULT_MCTS_PROFILE).topK, DEFAULT_MCTS_PROFILE.topK, '非整数 topK 回退');
  assert.equal(normalizeMctsProfile({ blockOppLeftMax: 1.5 }, DEFAULT_MCTS_PROFILE).blockOppLeftMax,
    DEFAULT_MCTS_PROFILE.blockOppLeftMax, '非整数 blockOppLeftMax 回退');
  assert.equal(normalizeMctsProfile({ rolloutPolicy: 42 }, DEFAULT_MCTS_PROFILE).rolloutPolicy,
    DEFAULT_MCTS_PROFILE.rolloutPolicy, '非字符串 rolloutPolicy 回退');
});

test('schema：resolveProfile 经 decideMCTS 落地——非法 profile 等价于默认（逐字节）', () => {
  const bad = { payoff: { rankFirst: NaN }, topK: -3, rolloutPolicy: '???', blockOppLeftMax: -9 };
  const a = decideMCTS(leadGame, 0, { ...baseOpts, profile: bad });
  const b = decideMCTS(leadGame, 0, { ...baseOpts, profile: DEFAULT_MCTS_PROFILE });
  assert.deepStrictEqual(a, b, '全非法 profile 与默认逐字节一致');
});

// ── ⑤ topK 真反证：候选集 > 5，topK 改值 → 行为可见地变 ───────────────
// 旧测试只有 4 个候选、topK=2 不影响结果；这里构造 11 个候选（6 单 + 对 +
// 两条顺子），启发式种子刻意选单张 ♠K。topK=1 时只评估种子 → 出 ♠K 单张；
// topK>=2 时 5 张顺子进入候选集并胜出 → 出顺子。证明「改值→行为变」。
const mkTopKGame = () => {
  const singles = ['♠3', '♥4', '♣5', '♦6', '♠7', '♥8'].map((r) => ({
    id: `${r}_x`, rank: r[1], suit: r[0], isJoker: false,
  }));
  const pair = [
    { id: '♠K_a', rank: 'K', suit: '♠', isJoker: false },
    { id: '♥K_a', rank: 'K', suit: '♥', isJoker: false },
  ];
  const hand = [...singles, ...pair];
  return {
    seed: 1, level: '2', hands: [hand, [], [], []], history: [], discard: [],
    lastPlay: null, lastPlaySeat: null, currentSeat: 0, passCount: 0,
    finished: [], finishRank: {}, phase: PHASE.PLAYING, players: [0, 1, 2, 3],
  };
};
const topKPol = {
  decide: (g, s) => {
    const p = enumeratePlays(g.hands[s], g.level, null)
      .filter((o) => o.cards.length === 1)
      .sort((a, b) => b.info.power - a.info.power);
    return p[0] ? { action: 'play', cards: p[0].cards } : null;
  },
  decideWithCfg: (g, s) => topKPol.decide(g, s),
  shouldYield: () => ({ pass: false }),
};

test('topK 真反证：候选 11 个，topK=1 出单张、topK=2 出顺子（行为可见地变）', () => {
  const game = mkTopKGame();
  const nCands = enumeratePlays(game.hands[0], game.level, null).length;
  assert.ok(nCands > 5, `候选集 ${nCands} 个 > 5（旧测试只有 4 个）`);
  const opts = { seed: 777, worlds: 8, maxSteps: 10, brainTier: 3, policy: topKPol };
  const r1 = decideMCTS(game, 0, { ...opts, topK: 1 });
  const r2 = decideMCTS(game, 0, { ...opts, topK: 2 });
  assert.equal(r1.cards.length, 1, 'topK=1：只评估启发式种子（单张 ♠K）');
  assert.equal(r1.cards[0].id, '♠K_a', 'topK=1：出单张 ♠K');
  assert.equal(r2.cards.length, 5, 'topK=2：5 张顺子进入候选集并胜出');
  assert.notDeepEqual(r1.cards, r2.cards, '改 topK 值 → 行为可见地变');
});

test('topK 经 profile.topK 注入同样生效（不依赖 opts.topK）', () => {
  const game = mkTopKGame();
  const opts = { seed: 777, worlds: 8, maxSteps: 10, brainTier: 3, policy: topKPol };
  const p1 = { ...DEFAULT_MCTS_PROFILE, topK: 1 };
  const p2 = { ...DEFAULT_MCTS_PROFILE, topK: 2 };
  const r1 = decideMCTS(game, 0, { ...opts, profile: p1 });
  const r2 = decideMCTS(game, 0, { ...opts, profile: p2 });
  assert.equal(r1.cards.length, 1, 'profile.topK=1 → 单张');
  assert.equal(r2.cards.length, 5, 'profile.topK=2 → 顺子');
});

// ── ⑥ rolloutPolicy 反证：spy 证明不同档位真传到 rollout ──────────────
// greedyMove 对 tier2/tier3 调 policy.decide(g,s,tier)，对 greedy 走 cheapMove
// （不调 policy.decide）。用 spy 记录传入的 tier，证明「改值→行为变」。
const rolloutSpyGame = () => {
  const deck = buildDeck().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const hands = [[], [], [], []];
  deck.forEach((c, i) => hands[i % 4].push(c));
  return {
    seed: 1, level: '2', hands, history: [], discard: [], lastPlay: null,
    lastPlaySeat: null, currentSeat: 0, passCount: 0, finished: [], finishRank: {},
    phase: PHASE.PLAYING, players: [0, 1, 2, 3],
  };
};
function rolloutTiers(optsExtra) {
  const tiers = [];
  const pol = {
    decide: (g, s, tier) => {
      tiers.push(tier);
      const p = enumeratePlays(g.hands[s], g.level, null);
      return p[0] ? { action: 'play', cards: p[0].cards } : null;
    },
    decideWithCfg: (g, s, tier) => pol.decide(g, s, tier),
    shouldYield: () => ({ pass: false }),
  };
  const game = rolloutSpyGame();
  const cands = enumeratePlays(game.hands[0], game.level, null).slice(0, 2)
    .map((c) => ({ cards: c.cards, info: c.info }));
  mctsRank(game, 0, cands, {
    seed: 777, worlds: 4, maxSteps: 6, brainTier: 3, policy: pol, ...optsExtra,
  });
  return [...new Set(tiers)];
}

test('rolloutPolicy 反证：tier2 → policy.decide(…,2)，tier3 → (…,3)（行为可见地变）', () => {
  assert.deepStrictEqual(rolloutTiers({ rolloutPolicy: 'tier2' }), [2]);
  assert.deepStrictEqual(rolloutTiers({ rolloutPolicy: 'tier3' }), [3]);
  assert.deepStrictEqual(rolloutTiers({ rolloutPolicy: 'greedy' }), [], 'greedy 走 cheapMove，不调 policy.decide');
});

test('rolloutPolicy 经 profile 注入 + schema 非法回退：非法串回到默认 tier2', () => {
  assert.deepStrictEqual(
    rolloutTiers({ profile: { rolloutPolicy: 'tier3' } }), [3], 'profile 注入 tier3 生效');
  assert.deepStrictEqual(
    rolloutTiers({ profile: { rolloutPolicy: 'nonsense' } }), [2], '非法串回退默认 tier2');
});

// ── ⑦ 单元级确定性契约：同 seed 两次 decideMCTS 逐字节一致 ────────────
test('确定性：同 seed 两次 decideMCTS 输出逐字节一致（不依赖端到端门禁）', () => {
  for (const game of [leadGame, followGame, blockGame]) {
    const a = decideMCTS(game, 0, { ...baseOpts });
    const b = decideMCTS(game, 0, { ...baseOpts });
    assert.deepStrictEqual(a, b, '同 seed 两次决策逐字节一致');
  }
  // 排名路径同样确定
  const cands = enumeratePlays(leadGame.hands[0], leadGame.level, null).slice(0, 4)
    .map((c) => ({ cards: c.cards, info: c.info }));
  const r1 = mctsRank(leadGame, 0, cands, { ...baseOpts });
  const r2 = mctsRank(leadGame, 0, cands, { ...baseOpts });
  assert.deepStrictEqual(r1, r2, '同 seed 两次排名逐字节一致');
});

// ── ⑧ 默认一致性锁定：rollout 签名默认 = mctsRank/evalPass 默认 = 40 ──
test('默认一致性：rollout 签名 maxSteps 默认 40 与 mctsRank/evalPass 默认一致', () => {
  const src = readFileSync(MCTS_SRC, 'utf8');
  // 三处默认是同一个 MECH_DEFAULTS.maxSteps(40)（签名 + 两处 ??）
  const sig = /export function rollout\(g, seat, maxSteps = MECH_DEFAULTS\.maxSteps,/.test(src);
  const qTY = (src.match(/opts\.maxSteps \?\? MECH_DEFAULTS\.maxSteps/g) || []).length;
  assert.ok(sig, 'rollout 签名默认来自 MECH_DEFAULTS.maxSteps');
  assert.equal(qTY, 2, 'mctsRank 与 evalPass 两处 maxSteps 默认同源');
  // 行为级锁定：不传 maxSteps 时，rollout 与显式 40 等价（默认 40 而非旧 80）
  const g1 = { ...leadGame, hands: leadGame.hands.map((h) => h.slice()) };
  const g2 = { ...leadGame, hands: leadGame.hands.map((h) => h.slice()) };
  const a = rollout(g1, 0, undefined, pol, undefined, null, DEFAULT_MCTS_PROFILE);
  const b = rollout(g2, 0, 40, pol, undefined, null, DEFAULT_MCTS_PROFILE);
  assert.equal(a, b, '默认 maxSteps === 显式 40（不是旧的 80）');
});

// ── ⑨ env knob 集中：resolveEnvConfig 直接可读口径（免子进程） ─────────
test('resolveEnvConfig：默认读 process.env，自定义 env 覆盖放行（口径逐字保留）', () => {
  const custom = {
    GD_MCTS_LEAD_TOPK: '12', GD_MCTS_PASS_SAME_WORLD: '1',
    GD_MCTS_TIME_BUDGET: '250', GD_MCTS_FIXED_BUDGET: '1',
  };
  assert.deepStrictEqual(resolveEnvConfig(custom), {
    leadTopK: 12, passSameWorld: true, timeBudgetRaw: '250', fixedBudget: true,
  });
  assert.deepStrictEqual(resolveEnvConfig({}), {
    leadTopK: 0, passSameWorld: false, timeBudgetRaw: undefined, fixedBudget: false,
  });
  // 非法值回退口径与旧读取点一致
  assert.equal(resolveEnvConfig({ GD_MCTS_LEAD_TOPK: '-2' }).leadTopK, 0);
  assert.equal(resolveEnvConfig({ GD_MCTS_LEAD_TOPK: '2.5' }).leadTopK, 0);
  assert.equal(resolveEnvConfig({ GD_MCTS_LEAD_TOPK: 'abc' }).leadTopK, 0);
  assert.equal(resolveEnvConfig({ GD_MCTS_PASS_SAME_WORLD: 'true' }).passSameWorld, false);
  assert.equal(resolveEnvConfig({ GD_MCTS_FIXED_BUDGET: 'yes' }).fixedBudget, false);
  // 默认参数：不传时读取 process.env（与改动前逐字节等价）
  const before = process.env.GD_MCTS_LEAD_TOPK;
  process.env.GD_MCTS_LEAD_TOPK = '7';
  try {
    assert.equal(resolveEnvConfig().leadTopK, 7, '默认参数仍读 process.env');
  } finally {
    if (before === undefined) delete process.env.GD_MCTS_LEAD_TOPK;
    else process.env.GD_MCTS_LEAD_TOPK = before;
  }
});
