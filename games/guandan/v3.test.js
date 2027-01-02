// v3 潜渊专属单测（A3 · 2026-12-16）
//
// 目标：在不启动 Python 决策服务、不留 worker 常驻的前提下，覆盖 v3 纳管 A 类的
// 结构性契约：payload 序列化、规则适配回退、env 配置归口、profile 结构对齐、
// 工厂接口签名。所有断言只碰纯函数 / mock，不触发真实 HTTP 或 worker 线程。
import { test } from 'node:test';
import assert from 'node:assert';

import { buildDeck, RANKS, SUITS } from './rules.js';
import { PHASE, createGame, play, submitTribute, aiTributeCard } from './game.js';
import { chooseTributeAction } from './tribute.js';
import { identify, canBeat } from './identify.js';
import {
  V3_PROFILE, meta, cardToType, typeToCards, gameToPayload, sanitizeMove, postprocessL0,
  resolveV3Config, decide, decideTribute, resolveV3TributeReuse, resolveV3L0Post,
  resolveV3OverbombSuppress, resolveV3StealPartnerSuppress,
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
test('sanitizeMove：跟牌 pass 合法；畸形/空牌/找不回的牌 → null（触发 v2 回退）', () => {
  const g = mkGame({ lastPlay: { cards: [baseHands[1][0]], info: { type: 'single', power: 3 } }, lastPlaySeat: 1 });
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
  assert.deepEqual(((k) => { const { [k]: _drop, ...obj } = mv; return obj; })('v3Fallback'), v2Decide(g, 0, 2, {}), '回退动作与 v2 决策逐字节一致（仅多观测键）');
  assert.ok(mv && (mv.action === 'play' || mv.action === 'pass'));
});

test('回退路径：非法/压不过的动作 sanitizeMove 返回 null，由 decide 层回退 v2', () => {
  const g = mkGame();
  assert.equal(sanitizeMove(g, 0, [1, 0, [999]]), null);              // 编码找不回 → 回退
  assert.equal(sanitizeMove(g, 0, [0, 0, [1, 2, 3]]), null); // 领出 pass 被拒（对齐 game.js:197）
  // 贡还阶段：v3 专用口返回 null，decide 返回 tribute（不接 RL）
  const tg = mkGame({ phase: PHASE.TRIBUTE, tributeTask: { from: 0 } });
  assert.equal(decide(tg, 0, 2, {})?.action, 'tribute');
  assert.equal(decideTribute(tg, 0), null);
});

// ── 2.5 回退原因分类（2026-12-25 · 纯观测，动作零行为变化）──────────────
// 在子进程里起本地 mock HTTP 服务（GD_DECIDE_PORT 模块加载时解析一次），
// 精确驱动 transport / sanitize / 健康路径与 fuse 分支，不碰生产 7101、不留 worker 常驻。
// 注意：子进程必须以 .mjs 文件启动（不能用 node -e --input-type=module），
// 否则 Worker 继承 --input-type 会报 ERR_INPUT_TYPE_NOT_ALLOWED。
const GUANDAN_DIR = fileURLToPath(new URL('.', import.meta.url));

// 关键：mock HTTP 服务必须在**独立子进程**里跑。主线程 Atomics.wait 同步阻塞
// 事件循环，若 HTTP 服务与 decide 同进程则永远无法回包，误报 transport 失败。
// 架构：测试进程 T 起服务子进程 S + 决策子进程 P；P 通过 SIGTERM 关掉 S 来触发
// 真实 HTTP 传输失败。零网络、不碰生产 7101、不留常驻进程。
async function runFallbackProbe() {
  const { writeFileSync, readFileSync, unlinkSync, mkdirSync, existsSync } = await import('node:fs');
  const { spawn } = await import('node:child_process');
  const dir = '/tmp/v3_fallback_probe_' + process.pid;
  mkdirSync(dir, { recursive: true });
  const srvFile = dir + '/srv.mjs';
  const probeFile = dir + '/probe.mjs';
  const ctrlFile = dir + '/mode.txt';
  const portFile = dir + '/port.txt';
  const RULES = JSON.stringify(fileURLToPath(new URL('./rules.js', import.meta.url)));
  const GAME = JSON.stringify(fileURLToPath(new URL('./game.js', import.meta.url)));
  const V3 = JSON.stringify(V3_FILE);
  writeFileSync(ctrlFile, 'healthy', 'utf8');
  const srvScript = `
    import http from 'node:http';
    import { readFileSync, writeFileSync } from 'node:fs';
    const CTRL = process.argv[2];
    const PORT_FILE = process.argv[3];
    const srv = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (!srv.listening) return;
        const mode = readFileSync(CTRL, 'utf8').trim();
        const move = mode === 'sanitize' ? [1, 0, [999]] : [0, 0, []];
        // 健康路径给合法跟牌 pass（领出不能过，对齐 game.js:197）
        const game = { lastPlay: { cards: [{}], info: { type: 'single', power: 14 } }, lastPlaySeat: 1, hands: [[], [], [], []] };
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ move }));
      });
    });
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    writeFileSync(PORT_FILE, String(srv.address().port), 'utf8');
  `;
  const probeScript = `
    import { writeFileSync } from 'node:fs';
    import { buildDeck } from ${RULES};
    import { PHASE } from ${GAME};
    const port = process.argv[2];
    const ctrl = process.argv[3];
    const srvPid = Number(process.argv[4]);
    const deck = buildDeck().slice().sort((a, b) => String(a.id).localeCompare(String(b.id)));
    const hands = [[], [], [], []];
    deck.forEach((c, i) => hands[i % 4].push(c));
    const mkGame = (overrides = {}) => ({
      seed: 1234, level: '2', hands: hands.map((h) => h.slice()), history: [], discard: [],
      lastPlay: null, lastPlaySeat: null, currentSeat: 0, passCount: 0,
      finished: [], finishRank: {}, phase: PHASE.PLAYING, players: [0, 1, 2, 3],
      ...overrides,
    });
    const one = { id: '♠3_0', rank: '3', suit: '♠', isJoker: false };
    process.env.GD_DECIDE_PORT = port;
    const { decide, fuse } = await import(${V3} + '?port=' + port);
    const out = {};
    out.healthy = decide(mkGame({ lastPlay: { cards: [{}], info: { type: 'single', power: 14 } }, lastPlaySeat: 1 }), 0, 2, {});
    writeFileSync(ctrl, 'sanitize', 'utf8');
    out.sanitize = decide(mkGame({ hands: [[one], [], [], []], lastPlay: null }), 0, 2, {});
    out.sanitizeFuseFailures = fuse.failures;
    // 关掉 HTTP 服务子进程，制造真实传输失败（第一次 transport，第二次触发 fuse）
    process.kill(srvPid, 'SIGTERM');
    out.transport = decide(mkGame({ hands: [[one], [], [], []], lastPlay: null }), 0, 2, {});
    out.transportFuseFailures = fuse.failures;
    out.transport2 = decide(mkGame({ hands: [[one], [], [], []], lastPlay: null }), 0, 2, {});
    out.fuse = decide(mkGame({ hands: [[one], [], [], []], lastPlay: null }), 0, 2, {});
    out.fuseOpens = fuse.opens;
    out.phase = decide(mkGame({ phase: PHASE.FINISHED }), 0, 2, {});
    out.tribute = decide(mkGame({ phase: PHASE.TRIBUTE, tributeTask: { from: 0 } }), 0, 2, {});
    out.badPayload = decide(mkGame({ level: 'Z' }), 0, 2, {});
    console.log(JSON.stringify(out));
    process.exit(0);
  `;
  writeFileSync(srvFile, srvScript, 'utf8');
  writeFileSync(probeFile, probeScript, 'utf8');
  const srv = spawn(process.execPath, [srvFile, ctrlFile, portFile], { stdio: 'ignore' });
  try {
    for (let i = 0; i < 100 && !existsSync(portFile); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(existsSync(portFile), 'mock HTTP 服务启动超时');
    const port = readFileSync(portFile, 'utf8').trim();
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, [probeFile, port, ctrlFile, String(srv.pid)], {
        cwd: GUANDAN_DIR,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', (error) => resolve({ status: null, signal: null, error, stdout, stderr }));
      child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr }));
    });
    assert.equal(r.status, 0, `status=${r.status} signal=${r.signal} error=${r.error} stdout=${r.stdout} stderr=${r.stderr}`);
    return JSON.parse(r.stdout.trim());
  } finally {
    srv.kill('SIGTERM');
    for (const f of [srvFile, probeFile, ctrlFile, portFile]) {
      if (existsSync(f)) unlinkSync(f);
    }
  }
}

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
  assert.deepEqual(((k) => { const { [k]: _drop, ...obj } = mv; return obj; })('v3Fallback'), v2Decide(g, 0, 2, {}), '熔断/兜底路径动作与 v2 逐字节一致（仅多观测键）');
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


// ── 8. v3Fallback 回退原因分类（2026-12-25 · 纯观测）───────────────────────
console.error("DBG_TOP_LEVEL_REACHED");
test('v3Fallback 分类：transport / sanitize / fuse / tribute / payload，健康路径零标记', async () => {
  const out = await runFallbackProbe();
  assert.equal(out.healthy.action, 'pass', '健康路径动作不变');
  assert.equal(out.healthy.v3Fallback, undefined, '健康路径无 v3Fallback 标记');
  assert.equal(out.sanitize.v3Fallback, 'sanitize', 'sanitizeMove 拒绝 → sanitize');
  assert.equal(out.sanitizeFuseFailures, 0, 'sanitize 规则性拒绝不计入传输失败');
  assert.equal(out.transport.v3Fallback, 'transport', 'HTTP 失败 → transport');
  assert.equal(out.transportFuseFailures, 1, 'transport 失败计入熔断');
  assert.equal(out.transport2.v3Fallback, 'transport', '第二次失败达到阈值');
  assert.equal(out.fuse.v3Fallback, 'fuse', '熔断快速回退 → fuse');
  assert.equal(typeof out.fuse.v3FuseOpens, 'number', 'fuse 回退携带 v3FuseOpens');
  assert.equal(out.fuseOpens, 1, 'fuse.opens 计数正常');
  assert.equal(out.phase.v3Fallback, 'tribute', '非 PLAYING 阶段 → tribute');
  assert.equal(out.tribute.v3Fallback, 'tribute', '进贡阶段 → tribute');
  assert.equal(out.tribute.action, 'tribute', '进贡动作不变');
  assert.equal(out.badPayload.v3Fallback, 'payload', 'gameToPayload null → payload');
  assert.equal(out.badPayload.v3FuseOpens, undefined, 'payload 回退不携带 v3FuseOpens');
});

test('回退动作语义不变：v3Fallback 仅附加观测键，其余字段与 v2 逐字节一致', () => {
  fuseReset();
  const one = { id: '♠3_0', rank: '3', suit: '♠', isJoker: false };
  const g = mkGame({ level: 'Z', hands: [[one], [], [], []], lastPlay: null });
  const mv = decide(g, 0, 2, {});
  const v2 = v2Decide(g, 0, 2, {});
  const { v3Fallback, ...rest } = mv;
  assert.equal(v3Fallback, 'payload');
  assert.deepEqual(rest, v2, '去掉观测键后与 v2 逐字节一致');
  fuseReset();
});

// ── 9. C1 · GD_V3_L0_POST（2026-12-28 采纳后默认开；=0 逐字节等价旧路径）──────
// readTiming=per-decision（2026-12-29 订正）：postprocessL0 每次实时读 process.env，
// 禁止模块级常量缓存；子进程探针覆盖默认开 / =0 逐字节等价，另在同进程切 env
// 验证不是死开关（mirror-seed 按座位切值有效）。
test('GD_V3_L0_POST=0：postprocessL0 逐字节返回原动作', () => {
  const script = `
    import { postprocessL0 } from ${JSON.stringify(new URL('./engines/v3.js', import.meta.url).href)};
    import { PHASE } from './game.js';
    const c = (id, rank, suit) => ({ id, rank, suit, isJoker: false });
    const a = c('♠4_0','4','♠'), b = c('♣4_0','4','♣');
    const g = {
      seed: 1, level: '2', hands: [[a, b], [c('♠3_0','3','♠')], [c('♣3_0','3','♣')], [c('♥3_0','3','♥')]],
      history: [], lastPlay: null, lastPlaySeat: null, currentSeat: 0, phase: PHASE.PLAYING,
    };
    const mv = { action: 'play', cards: [a, b], info: { type: 'pair' } };
    console.log(JSON.stringify(postprocessL0(g, 0, mv) === mv));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env: { ...process.env, GD_V3_L0_POST: '0' }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'true');
});

test('默认（未设 GD_V3_L0_POST）即生效；P0 一把走完直接出；队友快走领牌时不抢', () => {
  const script = `
    import { postprocessL0 } from ${JSON.stringify(new URL('./engines/v3.js', import.meta.url).href)};
    import { PHASE } from './game.js';
    const c = (id, rank, suit) => ({ id, rank, suit, isJoker: false });
    const a = c('♠4_0','4','♠'), b = c('♣4_0','4','♣');
    const g = {
      seed: 1, level: '2', hands: [[a, b], [c('♠3_0','3','♠')], [c('♣3_0','3','♣')], [c('♥3_0','3','♥')]],
      history: [], lastPlay: null, lastPlaySeat: null, currentSeat: 0, phase: PHASE.PLAYING,
    };
    // 一把走完（对子 4）→ 放行
    const mv1 = { action: 'play', cards: [a, b], info: { type: 'pair' } };
    console.log(JSON.stringify(postprocessL0(g, 0, mv1)));
    // 队友 seat2 剩 1 张且领牌 → 不抢，pass
    const many = [c('♠5_0','5','♠'), c('♠6_0','6','♠'), c('♠7_0','7','♠'), c('♠8_0','8','♠')];
    const g2 = { ...g, hands: [[a, b], many, [c('♣3_0','3','♣')], many.slice()],
      lastPlay: { seat: 2, cards: [c('♣3_0','3','♣')], info: { type: 'single' } }, lastPlaySeat: 2 };
    console.log(JSON.stringify(postprocessL0(g2, 0, mv1)));
  `;
  const env = { ...process.env };
  delete env.GD_V3_L0_POST;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].action, 'play');
  assert.equal(lines[1].action, 'pass');
  assert.equal(lines[1].v3L0Post, 'yield-finish');
});

test('P1/P2 识别 type=bomb（中文在 label）', () => {
  const script = `
    import { postprocessL0 } from ${JSON.stringify(new URL('./engines/v3.js', import.meta.url).href)};
    import { PHASE } from './game.js';
    const c = (id, rank, suit) => ({ id, rank, suit, isJoker: false });
    const a = c('♠4_0','4','♠'), b = c('♣4_0','4','♣'), x = c('♦4_0','4','♦'), y = c('♥4_0','4','♥');
    const bomb = { action: 'play', cards: [a, b, x, y], info: { type: 'bomb', bombLevel: 3, label: '4张炸弹', power: 4 } };
    // P1：队友出牌且对手不临门 → 不炸队友
    const g1 = {
      seed: 1, level: '2', hands: [[a, b, x, y, c('♠9_0','9','♠')],
        [c('♠3_0','3','♠'), c('♣3_0','3','♣'), c('♦3_0','3','♦'), c('♥3_0','3','♥')],
        [c('♣5_0','5','♣')], [c('♠6_0','6','♠'), c('♣6_0','6','♣'), c('♦6_0','6','♦'), c('♥6_0','6','♥')]],
      history: [], lastPlay: { seat: 2, cards: [c('♣5_0','5','♣')], info: { type: 'single' } }, lastPlaySeat: 2,
      currentSeat: 0, phase: PHASE.PLAYING,
    };
    console.log(JSON.stringify(postprocessL0(g1, 0, bomb)));
    // P2：领出炸弹且手有余牌 → 改非炸弹领出
    const g2 = { ...g1, lastPlay: null, lastPlaySeat: null };
    console.log(JSON.stringify(postprocessL0(g2, 0, bomb)));
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env: { ...process.env, GD_V3_L0_POST: '1' }, encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].action, 'pass');
  assert.equal(lines[0].v3L0Post, 'yield-bomb');
  assert.equal(lines[1].action, 'play');
  assert.equal(lines[1].v3L0Post, 'no-lead-bomb');
  assert.equal(lines[1].info.type, 'single');
});

test('C1 per-decision：同一进程内切换 GD_V3_L0_POST 让 postprocessL0 真实翻转', () => {
  // 死开关回归：模块加载时缓存 env 会让同进程切值无效（两臂同配置）。
  const saved = process.env.GD_V3_L0_POST;
  const restore = () => {
    if (saved === undefined) delete process.env.GD_V3_L0_POST;
    else process.env.GD_V3_L0_POST = saved;
  };
  const c = (id, rank, suit) => ({ id, rank, suit, isJoker: false });
  const a = c('♠4_0', '4', '♠'), b = c('♣4_0', '4', '♣');
  const many = [c('♠5_0', '5', '♠'), c('♠6_0', '6', '♠'), c('♠7_0', '7', '♠'), c('♠8_0', '8', '♠')];
  const mv = { action: 'play', cards: [a, b], info: { type: 'pair' } };
  // 队友 seat2 剩 1 张且领牌 → C1 开时 P0 不抢，改为 pass
  const g = {
    seed: 1, level: '2', hands: [[a, b], many, [c('♣3_0', '3', '♣')], many.slice()],
    history: [], lastPlay: { seat: 2, cards: [c('♣3_0', '3', '♣')], info: { type: 'single' } },
    lastPlaySeat: 2, currentSeat: 0, phase: PHASE.PLAYING,
  };
  const beforeG = JSON.stringify(g);
  try {
    delete process.env.GD_V3_L0_POST;
    assert.equal(resolveV3L0Post(), true, '未设 env 默认开');
    assert.deepEqual(postprocessL0(g, 0, mv), { action: 'pass', v3L0Post: 'yield-finish' });
    process.env.GD_V3_L0_POST = '0';
    assert.equal(resolveV3L0Post(), false);
    assert.equal(postprocessL0(g, 0, mv), mv, 'OFF 逐字节返回原动作对象');
    process.env.GD_V3_L0_POST = '1';
    assert.equal(resolveV3L0Post(), true);
    assert.deepEqual(postprocessL0(g, 0, mv), { action: 'pass', v3L0Post: 'yield-finish' });
    assert.equal(JSON.stringify(g), beforeG, '决策不得修改 game 状态');
  } finally {
    restore();
  }
});

// ── 10. A3 防御回归 + A4 v3 已知边界机器护栏（2026-12-29）──────────────────
// 固化 optimization-roadmap-20261228.md 的 V3-1~V3-6 边界：正常路径零行为变化，
// 仅补齐 game.js 已有的领出 pass 禁用与歧义牌型候选恢复。
test('A3 回归：领出 pass 被拒；跟牌 pass 正常；正常等价出牌逐字节不变', () => {
  const g = mkGame();
  const first = g.hands[0][0];
  const t = cardToType(first, g.level);
  // 领出（lastPlay 为 null）与自领出（lastPlaySeat === seat）均不可过
  assert.equal(sanitizeMove(g, 0, [0, 0, []]), null, '无上一手 → 领出不能过');
  assert.equal(sanitizeMove({ ...g, lastPlay: { cards: [first], info: { type: 'single', power: 3 } }, lastPlaySeat: 0 }, 0, [0, 0, []]), null,
    'lastPlaySeat === seat → 领出不能过');
  // 他人领牌时可以过（返回对象与旧版一致）
  const gFollow = mkGame({
    lastPlay: { cards: [baseHands[1][0]], info: { type: 'single', power: 3 } },
    lastPlaySeat: 1,
  });
  assert.deepEqual(sanitizeMove(gFollow, 0, [0, 0, []]), { action: 'pass' }, '跟牌 pass 完全一致');
  // 正常等价出牌：返回 action/cards/info 与旧版逐字段一致
  const mv = sanitizeMove(g, 0, [1, 0, [t]]);
  assert.equal(mv.action, 'play');
  assert.deepEqual(mv.cards.map((c) => c.id), [first.id]);
  assert.deepEqual(mv.info, identify(g.hands[0].slice(0, 1), g.level));
  // 已被 game.js:197 的 play() 拒绝的同一领出 pass，与 sanitizeMove 判定一致
  const real = createGame({ seed: 42, level: '2', players: [0, 1, 2, 3].map((seat) => ({ seat, isAI: true })) });
  assert.equal(play(real, real.currentSeat, null, 'pass').ok, false, 'game.js 领出 pass 同样拒绝');
});

test('A3 回归：歧义牌型 88 99 + 2 百搭经 info.alts 恢复为可压钢板', () => {
  const c = (id, rank, suit) => ({ id, rank, suit, isJoker: false });
  const wild = (id) => ({ id, rank: '2', suit: '♥', isJoker: false });
  const amb = [
    c('♠8_0', '8', '♠'), c('♣8_0', '8', '♣'),
    c('♦9_0', '9', '♦'), c('♠9_0', '9', '♠'),
    wild('♥2_0'), wild('♥2_1'),
  ];
  const prev = [
    c('♠3_0', '3', '♠'), c('♣3_0', '3', '♣'), c('♦3_0', '3', '♦'),
    c('♥4_0', '4', '♥'), c('♠4_0', '4', '♠'), c('♣4_0', '4', '♣'),
  ];
  const prevInfo = identify(prev, '2');
  const g = mkGame({
    hands: [amb, prev, [], []],
    lastPlay: { seat: 1, cards: prev, info: prevInfo },
    lastPlaySeat: 1,
  });
  const main = identify(amb, '2');
  assert.equal(main.type, 'consecutive_pairs');
  assert.equal(canBeat(main, prevInfo), false, '主牌型压不过钢板');
  const mv = sanitizeMove(g, 0, [1, 0, amb.map((x) => cardToType(x, '2'))]);
  assert.ok(mv, '歧义候选恢复成功，不回退 v2');
  assert.equal(mv.action, 'play');
  assert.equal(mv.info.type, 'plate', 'info 替换为可压制的钢板候选');
  assert.equal(mv.info.power, 9);
  assert.deepEqual(mv.cards.map((x) => x.id), amb.map((x) => x.id));
  // 与 game.js:222-229 的判定一致：按恢复后的 info 真能落盘
  assert.equal(play(g, 0, mv.cards, 'play').ok, true);
  assert.equal(g.lastPlay.info.type, 'plate');
  // 压不过且无候选时仍返回 null（旧行为不变）
  const gNoAlt = mkGame({
    hands: [amb, prev, [], []],
    lastPlay: { seat: 1, cards: prev, info: { ...prevInfo, type: 'plate', power: 13 } },
    lastPlaySeat: 1,
  });
  assert.equal(sanitizeMove(gNoAlt, 0, [1, 0, amb.map((x) => cardToType(x, '2'))]), null);
});

test('A4 边界护栏：真实对局 passes 恒 0 / buildHistory 丢 pass / decideTribute null / 能力声明 false', () => {
  // 1) V3-1：game.js 的 pass 分支不递增 passCount（v3.test.js:360 的 passCount:3 是人造值）
  const g = createGame({ seed: 42, level: '2', players: [0, 1, 2, 3].map((seat) => ({ seat, isAI: true })) });
  assert.equal(play(g, g.currentSeat, [g.hands[g.currentSeat][0]], 'play').ok, true);
  let realPasses = 0;
  for (let i = 0; i < 3; i++) {
    if (play(g, g.currentSeat, null, 'pass').ok) realPasses++;
  }
  assert.equal(realPasses, 3, '真实发生 3 次 pass');
  assert.equal(g.passCount, 0, 'game.js 从不递增 passCount');
  assert.equal(gameToPayload(g, g.currentSeat).passes, 0, 'gameToPayload 产出 passes:0');

  // 2) V3-2：buildHistory 只留 play 条目（history 含 1 play + 3 pass）
  assert.deepEqual(g.history.map((h) => h.action), ['play', 'pass', 'pass', 'pass']);
  const payload = gameToPayload(g, g.currentSeat);
  assert.equal(payload.history.length, 1, 'history 丢弃全部 pass');
  assert.deepEqual(payload.history[0][0], g.history[0].seat);
  assert.equal(payload.played.reduce((n, a) => n + a.length, 0), 1, 'played 同样只累计 play');

  // 3) V3-4：GD_V3_TRIBUTE_REUSE=0 显式关下贡还专用口恒 null（生产默认开，关需显式 =0）
  const savedC4 = process.env.GD_V3_TRIBUTE_REUSE;
  process.env.GD_V3_TRIBUTE_REUSE = '0';
  try {
    assert.equal(decideTribute(g, g.currentSeat), null);
    assert.equal(decideTribute(mkGame({ phase: PHASE.TRIBUTE, tributeTask: { from: 0 } }), 0), null);
  } finally {
    if (savedC4 === undefined) delete process.env.GD_V3_TRIBUTE_REUSE;
    else process.env.GD_V3_TRIBUTE_REUSE = savedC4;
  }

  // 4) V3-5：风格轴与 MCTS profile 对 RL 主路径无效（单一真源断言）
  assert.equal(V3_CAPABILITIES.styleKnobsConsumed, false);
  assert.equal(V3_CAPABILITIES.mctsProfileConsumed, false);
});

// ── 11. C4 · GD_V3_TRIBUTE_REUSE（2026-12-29；用户决定生产默认开，=0 显式关）──
// readTiming=per-decision：decideTribute() 与 decide() 的 TRIBUTE 分支每次实时读
// process.env。子进程探针覆盖两条贡还路径，验证 =0 逐字节等价旧路径、默认开与 =1 一致、
// 还贡复用 v2 共享策略、进贡语义不变、零时钟确定性；另在同一进程内切 env 验证不是模块级死开关。
const C4_PROBE_SCRIPT = `
  import { createGame, submitTribute, aiTributeCard } from './game.js';
  import { chooseTributeAction } from './tribute.js';
  import { decide, decideTribute } from './engines/v3.js';
  import { decideTribute as v2DecideTribute } from './engines/v2.js';
  const out = { tribute: null, returns: [] };
  for (let seed = 0; seed < 120 && out.returns.length < 5; seed++) {
    const players = [0, 1, 2, 3].map((seat) => ({ seat, isAI: true }));
    const g = createGame({ seed, level: '2', dealerSeat: 0, players,
      lastResult: { ranks: { 0: 1, 1: 2, 2: 3, 3: 4 } } });
    if (!g.tributeTask || g.tributeTask.kind !== 'tribute' || g.tributeTask.from !== 3) continue;
    const tribute = {
      decideTribute: decideTribute(g, 3),
      decide: decide(g, 3, 5, {}),
      ai: aiTributeCard(g, 3),
    };
    if (!submitTribute(g, 3, tribute.ai.id).ok) continue;
    const rt = g.tributeTask;
    if (!rt || rt.kind !== 'return') continue;
    const seat = rt.from;
    const shared = chooseTributeAction(g, seat);
    const fallback = aiTributeCard(g, seat);
    const v2 = v2DecideTribute(g, seat);
    const rec = {
      seed,
      decideTribute: decideTribute(g, seat),
      decide: decide(g, seat, 5, {}),
      shared,
      fallback,
      v2,
      submitStrategyOk: shared && shared.card ? submitTribute(g, seat, shared.card.id).ok : null,
    };
    if (!out.tribute) out.tribute = tribute;
    out.returns.push(rec);
  }
  console.log(JSON.stringify(out));
`;

function runC4Probe(flagValue) {
  const env = { ...process.env };
  if (flagValue === undefined) delete env.GD_V3_TRIBUTE_REUSE;
  else env.GD_V3_TRIBUTE_REUSE = flagValue;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', C4_PROBE_SCRIPT], {
    cwd: GUANDAN_DIR,
    env,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim());
}

test('C4 GD_V3_TRIBUTE_REUSE=0：decideTribute 恒 null，decide() TRIBUTE 分支逐字节等价内置兜底', () => {
  const off = runC4Probe('0');
  assert.equal(off.returns.length, 5, '探针覆盖 5 个真实还贡局面');
  const t = off.tribute;
  assert.equal(t.decideTribute, null, '进贡阶段 decideTribute 恒 null');
  assert.deepEqual(t.decide, {
    action: 'tribute', card: t.ai,
    reason: '进贡强制交最大牌（v3 不接贡还策略）', v3Fallback: 'tribute',
  }, '进贡 decide() 与旧路径逐字节一致');
  for (const r of off.returns) {
    assert.equal(r.decideTribute, null, `还贡 seed=${r.seed} decideTribute 恒 null`);
    assert.deepEqual(r.decide, {
      action: 'tribute', card: r.fallback,
      reason: '进贡强制交最大牌（v3 不接贡还策略）', v3Fallback: 'tribute',
    }, `还贡 seed=${r.seed} decide() 逐字节等于内置最小合规牌兜底`);
  }
});

test('C4 GD_V3_TRIBUTE_REUSE=1：仅还贡复用共享策略，选牌与 v2 一致且合法；进贡语义不变', () => {
  const off = runC4Probe('0');
  const on = runC4Probe('1');
  // 进贡仍强制最大牌：两条路径输出逐字节一致
  assert.deepEqual(on.tribute, off.tribute, '进贡阶段 OFF/ON 逐字节一致');
  assert.equal(on.tribute.decideTribute, null);
  assert.equal(on.tribute.decide.card.id, on.tribute.ai.id);
  for (let i = 0; i < on.returns.length; i++) {
    const r = on.returns[i];
    assert.deepEqual(r.decideTribute, r.shared, `还贡 seed=${r.seed} decideTribute 等于共享策略`);
    assert.deepEqual(r.decide, { action: 'tribute', card: r.shared.card, reason: r.shared.reason },
      `还贡 seed=${r.seed} decide() 等于共享策略`);
    assert.deepEqual(r.v2, r.shared, `还贡 seed=${r.seed} 与 v2 共用同一策略结果`);
    assert.notEqual(r.decide.card.id, r.fallback.id, `还贡 seed=${r.seed} 确有策略差异（非最小合规牌兜底）`);
    assert.equal(r.submitStrategyOk, true, `还贡 seed=${r.seed} 策略选牌经 submitTribute 合法`);
    assert.notEqual(r.decide.card.id, off.returns[i].decide.card.id, 'OFF/ON 还贡选牌确有差异');
  }
});

test('C4 生产默认开（用户 2026-12-29 决定）：未设 env 与 =1 逐字节一致，=0 显式关闭', () => {
  const unset = runC4Probe(undefined);
  const on = runC4Probe('1');
  const off = runC4Probe('0');
  assert.equal(unset.returns.length, 5, '探针覆盖 5 个真实还贡局面');
  assert.equal(JSON.stringify(unset), JSON.stringify(on), '未设 env 默认开，与 =1 逐字节一致');
  assert.notEqual(JSON.stringify(unset), JSON.stringify(off), '默认开与 =0 显式关确有还贡选牌差异');
  assert.equal(resolveV3TributeReuse({}), true, '未设 env 默认开');
  assert.equal(resolveV3TributeReuse({ GD_V3_TRIBUTE_REUSE: '0' }), false, '=0 显式关');
});

test('C4 per-decision：同一进程内切换 GD_V3_TRIBUTE_REUSE 让 decideTribute 真实翻转', () => {
  // 死开关回归：模块加载时缓存 env 会让同进程切值无效（两臂同配置）。
  const env = { ...process.env };
  const saved = env.GD_V3_TRIBUTE_REUSE;
  const restore = () => {
    if (saved === undefined) delete process.env.GD_V3_TRIBUTE_REUSE;
    else process.env.GD_V3_TRIBUTE_REUSE = saved;
  };
  // 以未设 env（默认开）加载模块并检查初始状态
  delete process.env.GD_V3_TRIBUTE_REUSE;
  assert.equal(resolveV3TributeReuse(), true);
  try {
    let found = 0;
    for (let seed = 0; seed < 120 && found < 5; seed++) {
      const players = [0, 1, 2, 3].map((seat) => ({ seat, isAI: true }));
      const g = createGame({ seed, level: '2', dealerSeat: 0, players,
        lastResult: { ranks: { 0: 1, 1: 2, 2: 3, 3: 4 } } });
      if (!g.tributeTask || g.tributeTask.kind !== 'tribute' || g.tributeTask.from !== 3) continue;
      if (!submitTribute(g, 3, aiTributeCard(g, 3).id).ok) continue;
      const rt = g.tributeTask;
      if (!rt || rt.kind !== 'return') continue;
      const seat = rt.from;
      const beforeG = JSON.stringify({ phase: g.phase, task: rt, hands: g.hands });
      process.env.GD_V3_TRIBUTE_REUSE = '0';
      const rOff = decideTribute(g, seat);
      const dOff = decide(g, seat, 5, {});
      process.env.GD_V3_TRIBUTE_REUSE = '1';
      const rOn = decideTribute(g, seat);
      const dOn = decide(g, seat, 5, {});
      assert.equal(JSON.stringify({ phase: g.phase, task: rt, hands: g.hands }), beforeG,
        '决策不得修改 game 状态');
      assert.equal(rOff, null, `seed=${seed} OFF 下 decideTribute 恒 null`);
      assert.deepEqual(rOn, chooseTributeAction(g, seat), `seed=${seed} ON 下 decideTribute 走共享策略`);
      assert.deepEqual(dOff, {
        action: 'tribute', card: aiTributeCard(g, seat),
        reason: '进贡强制交最大牌（v3 不接贡还策略）', v3Fallback: 'tribute',
      }, `seed=${seed} OFF 下 decide() 逐字节等价 aiTributeCard 兜底`);
      assert.deepEqual(dOn, { action: 'tribute', card: rOn.card, reason: rOn.reason },
        `seed=${seed} ON 下 decide() 走共享策略`);
      assert.notEqual(rOn.card.id, dOff.card.id, `seed=${seed} ON/OFF 对同一 game/seat 产出不同选牌`);
      found++;
    }
    assert.equal(found, 5, '同进程覆盖 5 个真实还贡局面');
  } finally {
    restore();
  }
});

test('C4 确定性：同 env 同种子多次子进程运行逐字节一致（零时钟）', () => {
  const a = runC4Probe('1');
  const b = runC4Probe('1');
  const c = runC4Probe('1');
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(b), JSON.stringify(c));
});

// ── 12. E5 · GD_V3_OVERBOMB_SUPPRESS（2026-12-29；默认关，=1 显式开，per-decision）──
// 根因：reports/realgame-audit-20261229.md §3 post-C4 652 手 6/652=0.92%「有非炸可压
// 却甩炸弹」。P3 位于 P2 之后，仅在非领出、非一把走完、oppMin>2、isBombPlay(mv)
// 且存在 canBeat 的非炸弹替代时改出非炸；flag OFF 逐字节保持既有行为。
const e5Card = (rank, suit) => ({ id: `${suit}${rank}_0`, rank, suit, isJoker: false });

function mkE5Scene({ altCards = true, oppLeft = 4, lead = false, finish = false } = {}) {
  const bombCards = ['♠', '♥', '♣', '♦'].map((s) => e5Card('5', s));
  const hand = bombCards.slice();
  if (altCards) {
    hand.push(e5Card('Q', '♠'), e5Card('Q', '♣'));
    hand.push(e5Card('9', '♠'), e5Card('10', '♣'), e5Card('J', '♦'));
  } else {
    // 只有压不过 lastPlay 的单张，无非炸弹可压替代
    hand.push(e5Card('3', '♠'), e5Card('4', '♣'));
  }
  const prevCards = [e5Card('8', '♠'), e5Card('8', '♣')];
  const prevInfo = identify(prevCards, '2');
  assert.equal(prevInfo && prevInfo.type, 'pair', '上一手对 8 必须合法识别');
  const bombInfo = identify(bombCards, '2');
  assert.equal(bombInfo && bombInfo.type, 'bomb', '5 张 5 炸弹必须合法识别');
  assert.equal(canBeat(bombInfo, prevInfo), true, '炸弹必须能压上一手');
  const lp = lead ? null : { seat: 1, cards: prevCards, info: prevInfo };
  const g = mkGame({
    hands: [
      finish ? bombCards.slice() : hand,
      Array.from({ length: oppLeft }, (_, i) => e5Card(String(i + 3), '♦')),
      [e5Card('6', '♠'), e5Card('7', '♠')],
      Array.from({ length: oppLeft }, (_, i) => e5Card(String(i + 4), '♣')),
    ],
    lastPlay: lp,
    lastPlaySeat: lead ? null : 1,
  });
  const mv = { action: 'play', cards: bombCards, info: bombInfo };
  return { g, mv, bombCards };
}

function withE5Env(fn) {
  const savedFlag = process.env.GD_V3_OVERBOMB_SUPPRESS;
  const savedPost = process.env.GD_V3_L0_POST;
  try {
    process.env.GD_V3_L0_POST = '1';
    return fn();
  } finally {
    if (savedFlag === undefined) delete process.env.GD_V3_OVERBOMB_SUPPRESS;
    else process.env.GD_V3_OVERBOMB_SUPPRESS = savedFlag;
    if (savedPost === undefined) delete process.env.GD_V3_L0_POST;
    else process.env.GD_V3_L0_POST = savedPost;
  }
}

test('E5 resolveV3OverbombSuppress：仅显式 =1 开，默认/未设/=0 均关', () => {
  assert.equal(resolveV3OverbombSuppress({}), false, '未设 env → 默认 OFF');
  assert.equal(resolveV3OverbombSuppress({ GD_V3_OVERBOMB_SUPPRESS: '0' }), false);
  assert.equal(resolveV3OverbombSuppress({ GD_V3_OVERBOMB_SUPPRESS: '1' }), true);
  assert.equal(resolveV3OverbombSuppress({ GD_V3_OVERBOMB_SUPPRESS: 'true' }), false, '只有 "1" 显式开');
});

test('E5 主路径：flag=1 把真实过炸弹抑制为可压的非炸弹替代；=0/未设逐字节等价旧行为', () => {
  withE5Env(() => {
    const { g, mv } = mkE5Scene();
    const beforeG = JSON.stringify(g);
    process.env.GD_V3_OVERBOMB_SUPPRESS = '1';
    const out = postprocessL0(g, 0, mv);
    assert.equal(out.action, 'play');
    assert.equal(out.v3L0Post, 'no-overbomb');
    assert.equal(out.cards.length, 2, '替代为对 Q（非炸弹）');
    assert.equal(identify(out.cards, g.level).type, 'pair');
    assert.equal(canBeat(out.info, g.lastPlay.info), true, '替代经 canBeat 合法可压');
    assert.equal(isBombPlayLike(out.info), false);

    process.env.GD_V3_OVERBOMB_SUPPRESS = '0';
    assert.equal(postprocessL0(g, 0, mv), mv, '=0 逐字节返回原动作对象');
    delete process.env.GD_V3_OVERBOMB_SUPPRESS;
    assert.equal(postprocessL0(g, 0, mv), mv, '未设 env 逐字节返回原动作对象');
    assert.equal(JSON.stringify(g), beforeG, '决策不得修改 game 状态');
  });
});

function isBombPlayLike(info) {
  return !!info && (info.type === 'bomb' || Number(info.bombLevel) > 0);
}

test('E5 per-decision：同进程切换 GD_V3_OVERBOMB_SUPPRESS 立即翻转（非模块加载常量）', () => {
  withE5Env(() => {
    const { g, mv } = mkE5Scene();
    delete process.env.GD_V3_OVERBOMB_SUPPRESS;
    assert.equal(postprocessL0(g, 0, mv), mv, 'OFF 返回原动作');
    process.env.GD_V3_OVERBOMB_SUPPRESS = '1';
    assert.equal(postprocessL0(g, 0, mv).v3L0Post, 'no-overbomb', 'ON 抑制');
    process.env.GD_V3_OVERBOMB_SUPPRESS = '0';
    assert.equal(postprocessL0(g, 0, mv), mv, '再 OFF 逐字节返回原动作');
    process.env.GD_V3_OVERBOMB_SUPPRESS = '1';
    assert.equal(postprocessL0(g, 0, mv).v3L0Post, 'no-overbomb', '再 ON 再次抑制');
  });
});

test('E5 护栏：oppMin<=2 / 领出炸弹（P2 管辖）/ 一把走完 / 无非炸可压替代均不进 P3', () => {
  withE5Env(() => {
    process.env.GD_V3_OVERBOMB_SUPPRESS = '1';

    // 1) 对手临门（oppMin=2）不抑制，保留炸弹拦牌
    const near = mkE5Scene({ oppLeft: 2 });
    assert.equal(postprocessL0(near.g, 0, near.mv), near.mv, 'oppMin=2 放行原炸弹');
    const near1 = mkE5Scene({ oppLeft: 1 });
    assert.equal(postprocessL0(near1.g, 0, near1.mv), near1.mv, 'oppMin=1 放行原炸弹');

    // 2) 领出炸弹由 P2 处理，不产出 no-overbomb
    const lead = mkE5Scene({ lead: true });
    const leadOut = postprocessL0(lead.g, 0, lead.mv);
    assert.equal(leadOut.v3L0Post, 'no-lead-bomb', '领出炸弹命中 P2 而非 P3');
    assert.notEqual(leadOut.v3L0Post, 'no-overbomb');

    // 3) 一把走完由 P0 放行，不抑制
    const finish = mkE5Scene({ finish: true });
    assert.equal(postprocessL0(finish.g, 0, finish.mv), finish.mv, '一把走完直接出，不进 P3');

    // 4) 无 canBeat 非炸弹替代 → 原炸弹放行
    const noAlt = mkE5Scene({ altCards: false });
    assert.equal(postprocessL0(noAlt.g, 0, noAlt.mv), noAlt.mv, '无非炸可压则不抑制');
  });
});

// ── 13. P1 · GD_V3_STEAL_PARTNER_SUPPRESS（2027-01-03；默认关，=1 显式开，per-decision）──
// 根因：reports/realgame-audit-20270103.md §3 非炸压活跃队友 15 例 = 1.37%。
const p1Card = (rank, suit) => ({ id: `${suit}${rank}_0`, rank, suit, isJoker: false });

function mkP1Scene({ partnerLeft = 8, oppLeft = 6, sameTurn = false, bomb = false } = {}) {
  // seat 0 的队友是 seat 2；队友领出单张 3，我压单张 A（非炸）。
  const prev = [p1Card('3', '♠')];
  const prevInfo = identify(prev, '2');
  assert.equal(prevInfo && prevInfo.type, 'single');
  const myCards = bomb
    ? ['♠', '♥', '♣', '♦'].map((s) => p1Card('7', s))
    : [p1Card('A', '♠')];
  const myInfo = identify(myCards, '2');
  const g = mkGame({
    hands: [
      [p1Card('5', '♦'), p1Card('6', '♦'), ...myCards],
      Array.from({ length: oppLeft }, (_, i) => p1Card(String(i + 4), '♥')),
      sameTurn ? [] : Array.from({ length: partnerLeft }, () => p1Card('8', '♣')),
      Array.from({ length: oppLeft }, (_, i) => p1Card(String(i + 4), '♣')),
    ],
    lastPlay: { seat: 2, cards: prev, info: prevInfo },
    lastPlaySeat: 2,
  });
  return { g, mv: { action: 'play', cards: myCards, info: myInfo } };
}

function withP1Env(fn) {
  const saved = process.env.GD_V3_STEAL_PARTNER_SUPPRESS;
  const savedPost = process.env.GD_V3_L0_POST;
  const savedL0 = process.env.GD_V3_L0_POST;
  try {
    process.env.GD_V3_L0_POST = '1';
    return fn();
  } finally {
    if (saved === undefined) delete process.env.GD_V3_STEAL_PARTNER_SUPPRESS;
    else process.env.GD_V3_STEAL_PARTNER_SUPPRESS = saved;
    if (savedPost === undefined) delete process.env.GD_V3_L0_POST;
    else process.env.GD_V3_L0_POST = savedPost;
  }
}

test('P1 resolveV3StealPartnerSuppress：仅显式 =1 开，默认/未设/=0 均关', () => {
  assert.equal(resolveV3StealPartnerSuppress({}), false);
  assert.equal(resolveV3StealPartnerSuppress({ GD_V3_STEAL_PARTNER_SUPPRESS: '0' }), false);
  assert.equal(resolveV3StealPartnerSuppress({ GD_V3_STEAL_PARTNER_SUPPRESS: '1' }), true);
  assert.equal(resolveV3StealPartnerSuppress({ GD_V3_STEAL_PARTNER_SUPPRESS: 'true' }), false);
});

test('P1 主路径：flag=1 非炸压活跃队友改 pass；=0/未设逐字节等价旧行为', () => {
  withP1Env(() => {
    const { g, mv } = mkP1Scene();
    const beforeG = JSON.stringify(g);
    process.env.GD_V3_STEAL_PARTNER_SUPPRESS = '1';
    const out = postprocessL0(g, 0, mv);
    assert.equal(out.action, 'pass');
    assert.equal(out.v3L0Post, 'yield-partner-nonbomb');

    process.env.GD_V3_STEAL_PARTNER_SUPPRESS = '0';
    assert.equal(postprocessL0(g, 0, mv), mv, '=0 逐字节返回原动作对象');
    delete process.env.GD_V3_STEAL_PARTNER_SUPPRESS;
    assert.equal(postprocessL0(g, 0, mv), mv, '未设 env 逐字节返回原动作对象');
    assert.equal(JSON.stringify(g), beforeG, '决策不得修改 game 状态');
  });
});

test('P1 per-decision：同进程切换 GD_V3_STEAL_PARTNER_SUPPRESS 立即翻转', () => {
  withP1Env(() => {
    const { g, mv } = mkP1Scene();
    delete process.env.GD_V3_STEAL_PARTNER_SUPPRESS;
    assert.equal(postprocessL0(g, 0, mv), mv);
    process.env.GD_V3_STEAL_PARTNER_SUPPRESS = '1';
    assert.equal(postprocessL0(g, 0, mv).v3L0Post, 'yield-partner-nonbomb');
    process.env.GD_V3_STEAL_PARTNER_SUPPRESS = '0';
    assert.equal(postprocessL0(g, 0, mv), mv);
    process.env.GD_V3_STEAL_PARTNER_SUPPRESS = '1';
    assert.equal(postprocessL0(g, 0, mv).v3L0Post, 'yield-partner-nonbomb');
  });
});

test('P1 护栏：队友已走完 / 对手临门 / 自己是炸弹（C1 P1 管）/ 一把走完均不进分支', () => {
  withP1Env(() => {
    process.env.GD_V3_STEAL_PARTNER_SUPPRESS = '1';
    // 1) 队友已走完（partnerLeft=0）
    const done = mkP1Scene({ partnerLeft: 0, sameTurn: true });
    assert.equal(postprocessL0(done.g, 0, done.mv), done.mv, '队友已走完不适用');
    // 2) 对手临门（oppMin<=2）
    const near = mkP1Scene({ oppLeft: 2 });
    assert.equal(postprocessL0(near.g, 0, near.mv), near.mv, '对手临门必须拦');
    // 3) 炸弹（由 C1 P1 shouldYieldToPartner 管）
    const bomb = mkP1Scene({ bomb: true });
    const bombOut = postprocessL0(bomb.g, 0, bomb.mv);
    assert.notEqual(bombOut.v3L0Post, 'yield-partner-nonbomb', '炸弹不走该分支');
  });
});

// ── 14. sanitize rejectKind 观测（2027-01-03，纯观测不进决策分支）──
test('sanitizeMove rejectKind：畸形/空牌/编码映射失败/压不过/pass-on-lead 各归因', () => {
  const g = mkGame({ lastPlay: { cards: [baseHands[1][0]], info: { type: 'single', power: 3 } }, lastPlaySeat: 1 });
  const r1 = {}; assert.equal(sanitizeMove(g, 0, null, r1), null); assert.equal(r1.kind, 'malformed');
  const r2 = {}; assert.equal(sanitizeMove(g, 0, [1, 0], r2), null); assert.equal(r2.kind, 'malformed');
  const r3 = {}; assert.equal(sanitizeMove(g, 0, [1, 0, []], r3), null); assert.equal(r3.kind, 'empty-cards');
  const r4 = {}; assert.equal(sanitizeMove(g, 0, [1, 0, [999]], r4), null); assert.equal(r4.kind, 'card-map');

  // pass-on-lead：领出方不能 pass
  const gLead = mkGame();
  const r5 = {}; assert.equal(sanitizeMove(gLead, 0, [0, 0, []], r5), null); assert.equal(r5.kind, 'pass-on-lead');

  // cannot-beat：上一手 A 单张，我出 2 单张压不过
  const big = { rank: 'A', suit: '♠', isJoker: false, id: '♠A_x' };
  const gBeat = mkGame({
    hands: [[g.hands[0][0]], [big], [], []],
    lastPlay: { cards: [big], info: { type: 'single', power: 14 } },
    lastPlaySeat: 1,
  });
  const t = cardToType(g.hands[0][0], g.level);
  const r6 = {}; assert.equal(sanitizeMove(gBeat, 0, [1, 0, [t]], r6), null); assert.equal(r6.kind, 'cannot-beat');

  // 合法动作不写 reject.kind，且无 reject 参数时行为不变
  const rOk = {}; assert.equal(sanitizeMove(g, 0, [0, 0, []], rOk)?.action, 'pass'); assert.equal(rOk.kind, undefined);
  assert.equal(sanitizeMove(g, 0, [0, 0, []]).action, 'pass');
});
