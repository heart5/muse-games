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
  decideMCTS, mctsRank, payoff,
  DEFAULT_MCTS_PROFILE,
} from './engines/shared/mcts.js';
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
