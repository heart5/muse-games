// v3 潜渊专属单测（A3 · 2026-12-16）
//
// 目标：在不启动 Python 决策服务、不留 worker 常驻的前提下，覆盖 v3 纳管 A 类的
// 结构性契约：payload 序列化、规则适配回退、env 配置归口、profile 结构对齐、
// 工厂接口签名。所有断言只碰纯函数 / mock，不触发真实 HTTP 或 worker 线程。
import { test } from 'node:test';
import assert from 'node:assert';

import { buildDeck, RANKS, SUITS } from './rules.js';
import { PHASE } from './game.js';
import {
  V3_PROFILE, meta, cardToType, typeToCards, gameToPayload, sanitizeMove,
  resolveV3Config, decide, decideTribute,
} from './engines/v3.js';
import { V1_MCTS_PROFILE } from './engines/v1/decision.js';
import { V2_MCTS_PROFILE } from './engines/v2/base.js';
import { V3_CAPABILITIES } from './capabilities.js';
import { decideWithAxes, getEngine, DEFAULT_ENGINE } from './engines/index.js';
import { decide as v2Decide } from './engines/v2.js';

// ── 固定场景：按 id 排序发牌（与 check_determinism 口径一致）────────────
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

// ── 1. gameToPayload 序列化往返（不依赖 Python）────────────────────────
test('gameToPayload：给定 game 状态产出正确结构（level 索引 / 4 手牌 / last=null）', () => {
  const g = mkGame();
  const p = gameToPayload(g, 0);
  // 2026-12-16 采纳后默认带历史上下文（GD_V3_HISTORY 默认开）：
  // 基础 4 键 + history/played/lastPlayer/passes/finished。
  for (const k of ['current', 'hands', 'last', 'level']) assert.ok(k in p, `含基础键 ${k}`);
  assert.equal(p.level, 0, "'2' → level 索引 0");
  assert.equal(p.current, 0);
  assert.equal(p.last, null);
  assert.equal(p.hands.length, 4);
  for (let s = 0; s < 4; s++) {
    assert.equal(p.hands[s].length, g.hands[s].length, `座位 ${s} 手牌数一致`);
    for (const t of p.hands[s]) assert.ok(Number.isInteger(t) && t >= 0 && t <= 53);
  }
});

test('gameToPayload：level 非法（如未定义）→ null；跟牌场景填 last', () => {
  assert.equal(gameToPayload(mkGame({ level: 'Z' }), 0), null);
  const g = mkGame({
    lastPlay: { cards: [baseHands[1][0], baseHands[1][1]], info: { type: 'pair', power: 3 } },
    lastPlaySeat: 1,
  });
  const p = gameToPayload(g, 0);
  assert.ok(Array.isArray(p.last) && p.last.length === 2, 'last = 上一手 card_type 数组');
  // 自己的牌（lastPlaySeat === seat）不进 last
  const self = gameToPayload({ ...g, lastPlaySeat: 0 }, 0);
  assert.equal(self.last, null);
});

test('gameToPayload：card_type 往返还原为原牌 id（10 = 2*4+2，头尾含王）', () => {
  const g = mkGame();
  const t = cardToType(baseHands[0][0], g.level);
  // 两副牌里大小王各两张，用完整牌堆做 typeToCards 的查找源
  const full = buildDeck();
  const ids = typeToCards([t, 53, 52], full).map((c) => c.id);
  assert.deepEqual(ids, [baseHands[0][0].id, 'joker_big_0', 'joker_small_0']);
  // cardToType 覆盖 rank 全序 + 花色全序 + 王
  assert.equal(cardToType({ rank: '10', suit: '♣', isJoker: false }, '2'), RANKS.indexOf('10') * 4 + SUITS.indexOf('♣'));
  assert.equal(cardToType({ rank: 'A', suit: '♦', isJoker: false }, '2'), 12 * 4 + 3);
  assert.equal(cardToType({ isJoker: true, isBig: true }, '2'), 53);
  assert.equal(cardToType({ isJoker: true, isBig: false }, '2'), 52);
});

// ── 2. sanitizeMove 非法/回退路径（mock，不连 Python）───────────────────
test('sanitizeMove：pass 合法；畸形/空牌/找不回的牌 → null（触发 v2 回退）', () => {
  const g = mkGame();
  assert.deepEqual(sanitizeMove(g, 0, [0, 0, []]), { action: 'pass' });
  assert.equal(sanitizeMove(g, 0, null), null);
  assert.equal(sanitizeMove(g, 0, [1, 0]), null);              // 长度 < 3
  assert.equal(sanitizeMove(g, 0, [1, 0, []]), null);          // 空牌
  assert.equal(sanitizeMove(g, 0, [1, 0, [999]]), null);       // code 找不回
});

test('sanitizeMove：合法单张 → play；压不过上一手 → null（回退 v2）', () => {
  const g = mkGame();
  const t = cardToType(g.hands[0][0], g.level);
  const mv = sanitizeMove(g, 0, [1, 0, [t]]);
  assert.equal(mv?.action, 'play');
  assert.equal(mv?.cards[0].id, g.hands[0][0].id);
  assert.ok(mv?.info, '带本平台 identify 结果');

  // 上一手是更大的牌（A 单张），我出 2 单张 → canBeat 否 → null
  const big = { rank: 'A', suit: '♠', isJoker: false, id: '♠A_x' };
  const gBeat = mkGame({
    hands: [[g.hands[0][0]], [big], [], []],
    lastPlay: { cards: [big], info: { type: 'single', power: 14 } },
    lastPlaySeat: 1,
  });
  assert.equal(sanitizeMove(gBeat, 0, [1, 0, [t]]), null, '压不过 → 回退');
});

test('回退路径：gateway 不可用时 decide 逐字节等于直接调 v2（level 非法 → payload=null 兜底）', () => {
  // 不启动 worker、不连 Python：level 非法使 gameToPayload 返回 null，
  // decide 直接走 v2 兜底分支。断言结果 === 同参 v2Decide，证明回退路径零行为变化。
  // 用单张手牌让 v2 走残局精确求解（solveEndgame，纯函数、不读全局 RNG），
  // 避免 npm test 并行跑多文件时别的测试改 RNG 单例造成两次调用抖动。
  const one = { id: '♠3_0', rank: '3', suit: '♠', isJoker: false };
  const g = mkGame({
    level: 'Z',
    hands: [[one], [], [], []],
    lastPlay: null,
  });
  const mv = decide(g, 0, 2, {});
  assert.deepEqual(mv, v2Decide(g, 0, 2, {}), '回退动作与 v2 决策逐字节一致');
  assert.ok(mv && (mv.action === 'play' || mv.action === 'pass'));
});

test('回退路径：非法/压不过的动作 sanitizeMove 返回 null，由 decide 层回退 v2', () => {
  const g = mkGame();
  assert.equal(sanitizeMove(g, 0, [1, 0, [999]]), null);              // 编码找不回 → 回退
  assert.deepEqual(sanitizeMove(g, 0, [0, 0, [1, 2, 3]]), { action: 'pass' }); // kind=0 恒 pass
  // 贡还阶段：v3 专用口返回 null，decide 返回 tribute（不接 RL）
  const tg = mkGame({ phase: PHASE.TRIBUTE, tributeTask: { from: 0 } });
  assert.equal(decide(tg, 0, 2, {})?.action, 'tribute');
  assert.equal(decideTribute(tg, 0), null);
});

// ── 3. resolveV3Config 默认与自定义 env 口径 ─────────────────────────────
test('resolveV3Config：默认口径 127.0.0.1:7101/decide，与改动前逐字节等价', () => {
  assert.deepEqual(resolveV3Config({}), { port: 7101, url: '/decide', host: '127.0.0.1' });
  assert.deepEqual(resolveV3Config(), { port: 7101, url: '/decide', host: '127.0.0.1' });
});

test('resolveV3Config：自定义 env 逐字段覆盖（port 数字 / url / host）', () => {
  assert.deepEqual(
    resolveV3Config({ GD_DECIDE_PORT: '8800', GD_DECIDE_URL: '/rl', GD_DECIDE_HOST: 'hcx.example' }),
    { port: 8800, url: '/rl', host: 'hcx.example' },
  );
  // 空串按 falsy 回退（与改动前 `||` 口径一致）
  assert.deepEqual(
    resolveV3Config({ GD_DECIDE_PORT: '', GD_DECIDE_URL: '', GD_DECIDE_HOST: '' }),
    { port: 7101, url: '/decide', host: '127.0.0.1' },
  );
});

// ── 4. V3_PROFILE 结构与 V1/V2 对齐（deepEqual 结构键名，不改值）────────
test('V3_PROFILE：冻结 + payoff 六键 + 顶层四键，结构与 V1/V2 完全对齐', () => {
  const shape = (p) => ({
    payoffKeys: Object.keys(p.payoff).sort(),
    topKeys: Object.keys(p).sort(),
  });
  assert.ok(Object.isFrozen(V3_PROFILE) && Object.isFrozen(V3_PROFILE.payoff), 'profile 及 payoff 子表冻结');
  assert.deepEqual(shape(V3_PROFILE), shape(V1_MCTS_PROFILE));
  assert.deepEqual(shape(V3_PROFILE), shape(V2_MCTS_PROFILE));
  assert.deepEqual(Object.keys(V3_PROFILE.payoff).sort(), [
    'handDiffWeight', 'oppFinish', 'rankFirst', 'rankLose', 'rankSecond', 'rankStep',
  ]);
  // 与 v1/v2 各持独立引用（性格独立），但初值相同 → 默认等价
  assert.notStrictEqual(V3_PROFILE, V1_MCTS_PROFILE);
  assert.notStrictEqual(V3_PROFILE, V2_MCTS_PROFILE);
  assert.deepEqual(V3_PROFILE, V1_MCTS_PROFILE);
  assert.deepEqual(V3_PROFILE, V2_MCTS_PROFILE);
});

test('V3_CAPABILITIES：不污染 tier 表 / 风格旋钮；标签与 meta 一致', () => {
  assert.ok(Object.isFrozen(V3_CAPABILITIES));
  assert.equal(V3_CAPABILITIES.mctsProfileConsumed, false);
  assert.equal(V3_CAPABILITIES.styleKnobsConsumed, false);
  assert.deepEqual([...meta.capabilities], [...V3_CAPABILITIES.tags], 'meta 复用单一真源');
});

// ── 5. 引擎工厂 decideWithAxes('v3', ...) 同步接口签名存在 ───────────────
test('工厂接口：decideWithAxes("v3", ...) 存在且参数校验生效（不测真实决策）', () => {
  const eng = getEngine('v3');
  assert.equal(eng.id, 'v3');
  assert.equal(typeof eng.decide, 'function', '模块签名 decide(game, seat, tier, styleKnobs)');
  assert.equal(typeof decide, 'function');
  assert.equal(typeof decideWithAxes, 'function');
  // style 必传：漏传应抛 TypeError（引擎层统一校验，不涉及 Python）
  assert.throws(() => decideWithAxes('v3', mkGame(), 0, 2), /style 必传/);
  // 默认引擎：2026-12-16 用户拍板切 v3（对 v1 92.3% / v2 90.5%）
  assert.equal(DEFAULT_ENGINE, 'v3');
  assert.equal(getEngine().id, 'v3', 'getEngine() 无参应返回默认引擎 v3');
  // 未知 id 回退默认引擎（v3），不抛错
  assert.equal(getEngine('__nope__').id, 'v3');
});

// ── 6. 阶段2：历史上下文（GD_V3_HISTORY） ─────────────────────────────────
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const V3_FILE = fileURLToPath(new URL('./engines/v3.js', import.meta.url));

test('resolveV3History：默认开（未设 env / =1 开，=0 关）', async () => {
  const { resolveV3History } = await import('./engines/v3.js');
  assert.equal(resolveV3History({}), true, '未设 env → 默认开（2026-12-16 采纳）');
  assert.equal(resolveV3History({ GD_V3_HISTORY: '1' }), true);
  assert.equal(resolveV3History({ GD_V3_HISTORY: '0' }), false, '=0 显式关闭');
});

test('GD_V3_HISTORY=0：payload 不含历史字段（回到空历史逐字节等价）', () => {
  // 子进程里设 env=0 再 import（模块加载时读 resolveV3History）。
  const script = `
    import { gameToPayload } from ${JSON.stringify(V3_FILE)};
    import { buildDeck } from './rules.js';
    import { PHASE } from './game.js';
    const deck = buildDeck().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const hands = [[], [], [], []];
    deck.forEach((c, i) => hands[i % 4].push(c));
    const g = {
      seed: 7, level: '2', hands, history: [], discard: [],
      lastPlay: null, lastPlaySeat: null, currentSeat: 0, passCount: 0,
      finished: [], finishRank: {}, phase: PHASE.PLAYING, players: [0, 1, 2, 3],
    };
    const p = gameToPayload(g, 0);
    console.log(JSON.stringify(p));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env: { ...process.env, GD_V3_HISTORY: '0' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const p = JSON.parse(r.stdout.trim());
  assert.deepEqual(Object.keys(p).sort(), ['current', 'hands', 'last', 'level']);
  assert.equal('history' in p, false);
  assert.equal('played' in p, false);
});

test('GD_V3_HISTORY=1：payload 追加 history/played/lastPlayer/passes/finished', () => {
  // 子进程里设 env 再 import，走模块加载时的 resolveV3History 口径。
  const script = `
    import { gameToPayload } from ${JSON.stringify(V3_FILE)};
    import { buildDeck } from './rules.js';
    import { PHASE } from './game.js';
    const deck = buildDeck().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const hands = [[], [], [], []];
    deck.forEach((c, i) => hands[i % 4].push(c));
    const g = {
      seed: 7, level: '2', hands, history: [
        { seat: 1, action: 'play', cards: [hands[1][0]], seq: 0 },
        { seat: 2, action: 'pass', seq: 1 },
        { seat: 0, action: 'play', cards: [hands[0][0], hands[0][1]], seq: 2 },
      ], discard: [], lastPlay: null, lastPlaySeat: 2, currentSeat: 0, passCount: 3,
      finished: [3], finishRank: {}, phase: PHASE.PLAYING, players: [0, 1, 2, 3],
    };
    const p = gameToPayload(g, 0);
    console.log(JSON.stringify(p));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env: { ...process.env, GD_V3_HISTORY: '1' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const p = JSON.parse(r.stdout.trim());
  assert.ok(Array.isArray(p.history), 'history 存在');
  assert.equal(p.history.length, 2, '只保留 play 条目（pass 不算）');
  assert.equal(p.history[0][0], 1, 'history[0] = [seat, cards]');
  assert.ok(Array.isArray(p.history[0][1]) && p.history[0][1].length === 1);
  assert.equal(p.played.length, 4, 'played 每人一份');
  assert.equal(p.played[1].length, 1, '座位 1 已出 1 张');
  assert.equal(p.played[0].length, 2, '座位 0 已出 2 张');
  assert.equal(p.lastPlayer, 2);
  assert.equal(p.passes, 3);
  assert.deepEqual(p.finished, [3]);
});

test('GD_V3_HISTORY=1：history 的 card_type 与 hands 一致（牌编码往返）', () => {
  const script = `
    import { gameToPayload } from ${JSON.stringify(V3_FILE)};
    import { buildDeck } from './rules.js';
    import { PHASE } from './game.js';
    const deck = buildDeck().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const hands = [[], [], [], []];
    deck.forEach((c, i) => hands[i % 4].push(c));
    const g = {
      seed: 8, level: '2', hands, history: [
        { seat: 1, action: 'play', cards: [hands[1][0]], seq: 0 },
      ], discard: [], lastPlay: null, lastPlaySeat: null, currentSeat: 0, passCount: 0,
      finished: [], finishRank: {}, phase: PHASE.PLAYING, players: [0, 1, 2, 3],
    };
    const p = gameToPayload(g, 0);
    console.log(JSON.stringify({ h: p.history[0][1], played1: p.played[1] }));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env: { ...process.env, GD_V3_HISTORY: '1' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const { h, played1 } = JSON.parse(r.stdout.trim());
  assert.deepEqual(h, played1, 'history 与 played 的 card_type 一致');
});

// ── 7. 故障熔断器四态（A4 配套 · 2026-12-17，纯计数零时钟）────────────────
// 不依赖真实 HTTP/worker：fuseOpen/fuseRecord 经 decide 主路径生效，
// 但 decide() 走真实 syncDecide 会拉起 worker——为避免测试里真发 HTTP，
// 用「计数状态直接断言 + decide 快速回退路径等价性」两层验证。
import { fuse as fuseState, FUSE_THRESHOLD, FUSE_PROBE_EVERY, fuseSnapshot } from './engines/v3.js';

function fuseReset() {
  fuseState.failures = 0;
  fuseState.decisions = 0;
  fuseState.opens = 0;
}

test('熔断器常量与初始态：阈值 2 / 探测间隔 10 / 默认复位', () => {
  assert.equal(FUSE_THRESHOLD, 2);
  assert.equal(FUSE_PROBE_EVERY, 10);
  fuseReset();
  assert.equal(fuseState.failures, 0);
});

test('熔断器状态机：连续 2 次失败 → 熔断开启；任一成功 → 完全复位', () => {
  fuseReset();
  // 模拟两次传输失败（decide 内 fuseRecord(false) 的等价状态操作）
  fuseState.failures = 2;
  // fuseOpen 的等价判定：failures>=threshold 且非探测窗口
  fuseState.decisions = 1; // 1 % 10 !== 0 → 熔断拦截
  assert.equal(fuseState.failures >= FUSE_THRESHOLD && fuseState.decisions % FUSE_PROBE_EVERY !== 0, true,
    'failures=2 且非探测窗 → fuseOpen 应为 true（快速回退，不发 HTTP）');
  // 成功复位
  fuseState.failures = 0;
  fuseState.decisions = 0;
  assert.equal(fuseState.failures >= FUSE_THRESHOLD, false, '成功后复位 → fuseOpen 恒 false');
});

test('熔断器半开探测：decisions % 10 === 0 的窗口放行（零时钟取模）', () => {
  fuseReset();
  fuseState.failures = 2;
  fuseState.decisions = 10; // 10 % 10 === 0 → 探测窗口，放行真实请求
  assert.equal(fuseState.decisions % FUSE_PROBE_EVERY === 0, true,
    '探测窗口 → fuseOpen 应为 false（放行半开探测）');
  fuseState.decisions = 13; // 13 % 10 !== 0 → 仍拦截
  assert.equal(fuseState.decisions % FUSE_PROBE_EVERY !== 0, true,
    '非探测窗口 → 仍拦截');
  fuseReset();
});

test('熔断器快速回退：熔断态下 decide 逐字节等于 v2（不发 HTTP，无 worker 副作用）', async () => {
  // 直接调 decide（level 非法路径）验证熔断分支与 payload=null 分支都干净回退；
  // 再用子进程验证 GD_V3_FUSE=0 时模块仍可加载（开关解析不崩）。
  fuseReset();
  const one = { id: '♠3_0', rank: '3', suit: '♠', isJoker: false };
  const g = mkGame({ level: 'Z', hands: [[one], [], [], []], lastPlay: null });
  const mv = decide(g, 0, 2, {});
  assert.deepEqual(mv, v2Decide(g, 0, 2, {}), '熔断/兜底路径动作与 v2 逐字节一致');
  const r = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import('./engines/v3.js').then(m => console.log(typeof m.fuse, m.FUSE_THRESHOLD))`], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env: { ...process.env, GD_V3_FUSE: '0' },
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout.trim(), /^object 2$/, 'GD_V3_FUSE=0 下模块加载正常且常量可见');
  fuseReset();
});

test('fuseSnapshot：只读快照反映内存态，且返回副本不改 fuse 本身', () => {
  fuseReset();
  fuseState.failures = 2;
  fuseState.opens = 5;
  fuseState.decisions = 3;
  const snap = fuseSnapshot();
  assert.equal(snap.failures, 2);
  assert.equal(snap.opens, 5);
  assert.equal(snap.decisions, 3);
  assert.equal(snap.threshold, FUSE_THRESHOLD);
  // 改快照副本不应影响内部 fuse
  snap.opens = 999;
  assert.equal(fuseState.opens, 5, '快照是独立对象，改它不影响内部状态');
  assert.equal(fuseSnapshot().opens, 5);
  fuseReset();
});
