// T1 进贡先验（tributePins）单测
//
// 本步（S2）只引入**纯函数**：从 game.tributeLog 提取「已确知的换牌」为 {cardId, holder}。
// 不接采样路径（那是 S3），因此对现有行为零影响——本文件只锁定事实提取的正确性。
//
// 参照：reports/t1-tribute-pins-feasibility-1214.md §4.2 算法草案
import { test } from 'node:test';
import assert from 'node:assert';
import { tributePins } from './mcts.js';

/** 造一张最小可用的牌对象（与 rules.js buildDeck 同形） */
const card = (id, rank = '5', suit = '♠') => ({
  id, rank, suit, isJoker: false, isBig: false,
});

/** 造一个最小 game 对象：只有 tributeLog 与 history 是 tributePins 关心的 */
const game = ({ tributeLog = [], history = [] } = {}) => ({ tributeLog, history });

test('单下进贡：末游(3)→头游(0)，pin 指向受贡方', () => {
  const c = card('♠A_0', 'A');
  const g = game({ tributeLog: [{ type: 'tribute', from: 3, to: 0, card: c }] });
  assert.deepEqual(tributePins(g), [{ cardId: '♠A_0', holder: 0 }]);
});

test('进贡 + 还贡两条都进 pins，方向各自正确', () => {
  const up = card('♠A_0', 'A');
  const back = card('♥3_0', '3', '♥');
  const g = game({
    tributeLog: [
      { type: 'tribute', from: 3, to: 0, card: up },
      { type: 'return', from: 0, to: 3, card: back },
    ],
  });
  assert.deepEqual(tributePins(g), [
    { cardId: '♠A_0', holder: 0 },
    { cardId: '♥3_0', holder: 3 },
  ]);
});

test('双下：两对换牌共 4 条 pin，各自归位', () => {
  const g = game({
    tributeLog: [
      { type: 'tribute', from: 3, to: 0, card: card('♠A_0') },
      { type: 'tribute', from: 2, to: 1, card: card('♠K_0', 'K') },
      { type: 'return', from: 0, to: 3, card: card('♥3_0', '3', '♥') },
      { type: 'return', from: 1, to: 2, card: card('♥4_0', '4', '♥') },
    ],
  });
  const pins = tributePins(g);
  assert.equal(pins.length, 4);
  assert.deepEqual(pins.map((p) => p.holder), [0, 1, 3, 2]);
});

test('抗贡成功：anti_tribute 无 card，不产生任何 pin', () => {
  const g = game({
    tributeLog: [{ type: 'anti_tribute', seats: [3], message: '抗贡成功，头游先出' }],
  });
  assert.deepEqual(tributePins(g), []);
});

test('无 tributeLog / 空数组 / 非对象 → 空数组（安全降级）', () => {
  assert.deepEqual(tributePins(game()), []);
  assert.deepEqual(tributePins(game({ tributeLog: [] })), []);
  assert.deepEqual(tributePins({}), []);
  assert.deepEqual(tributePins(null), []);
  assert.deepEqual(tributePins(undefined), []);
});

test('该牌已被打出（history 有 play）→ 丢弃该 pin，避免与已出集合冲突', () => {
  const c = card('♠A_0', 'A');
  const g = game({
    tributeLog: [{ type: 'tribute', from: 3, to: 0, card: c }],
    history: [{ action: 'play', cards: [c] }],
  });
  assert.deepEqual(tributePins(g), []);
});

test('同一张牌重复登记 → 只保留首次（去重）', () => {
  const c = card('♠A_0', 'A');
  const g = game({
    tributeLog: [
      { type: 'tribute', from: 3, to: 0, card: c },
      { type: 'tribute', from: 3, to: 0, card: c },
    ],
  });
  assert.equal(tributePins(g).length, 1);
});

test('非法条目一律跳过：座位越界 / 类型未知 / 缺 card', () => {
  const g = game({
    tributeLog: [
      { type: 'tribute', from: 3, to: 7, card: card('♠A_0') },     // 座位越界
      { type: 'tribute', from: 3, to: 0, card: null },              // 缺 card
      { type: 'bogus', from: 3, to: 0, card: card('♠K_0') },        // 未知类型
      { type: 'tribute', from: 3, to: -1, card: card('♠Q_0') },     // 负座位
      { type: 'tribute', from: 3, to: 0, card: card('♠J_0', 'J') }, // 合法
    ],
  });
  assert.deepEqual(tributePins(g), [{ cardId: '♠J_0', holder: 0 }]);
});

test('纯函数：多次调用结果相同，且不修改传入的 game', () => {
  const c = card('♠A_0', 'A');
  const log = [{ type: 'tribute', from: 3, to: 0, card: c }];
  const g = game({ tributeLog: log });
  const snapshot = JSON.stringify(g);
  const a = tributePins(g);
  const b = tributePins(g);
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(g), snapshot, '不得修改入参');
});

// ── S3：约束采样接入 ─────────────────────────────────────────────
import { sampleWorld, validateWorld, unknownPool } from './mcts.js';
import { buildDeck } from '../../rules.js';

/**
 * 造一个「已进贡完毕」的可采样局面。
 * ⚠️ 必须真实搬牌：真实流程 `game.js:160-176` 里 submitTribute 会从进贡方 splice 出、
 * push 进受贡方。若只写 tributeLog 不搬牌，那张牌仍在进贡方手里，
 * 就不在 unknownPool 中，约束无从施加（曾因此误判为函数有 bug）。
 */
function fullGame() {
  const deck = buildDeck();
  const hands = [[], [], [], []];
  deck.forEach((c, i) => hands[i % 4].push(c));
  const gi = hands[3].findIndex((c) => !c.isJoker);
  const [given] = hands[3].splice(gi, 1);   // 从末游手里拿走
  hands[0].push(given);                     // 交给头游
  return {
    level: '2',
    hands,
    history: [],
    tributeLog: [{ type: 'tribute', from: 3, to: 0, card: given }],
    __givenId: given.id,
  };
}

function rngFactory(seed = 12345) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('S3 默认关闭：采样世界与基线完全相同（零行为变化）', () => {
  const g = fullGame();
  const prev = process.env.GD_MCTS_TRIBUTE_PINS;
  delete process.env.GD_MCTS_TRIBUTE_PINS;
  const w1 = sampleWorld(g, 0, rngFactory(999));
  const w2 = sampleWorld(g, 0, rngFactory(999));
  assert.deepEqual(w1, w2, '同种子两次必须一致');
  assert.deepEqual(validateWorld(g, 0, w1), [], '世界必须自洽');
  if (prev === undefined) delete process.env.GD_MCTS_TRIBUTE_PINS;
  else process.env.GD_MCTS_TRIBUTE_PINS = prev;
});

test('S3 开关打开：pin 到的牌必然落在 holder 手上', () => {
  const g = fullGame();
  const prev = process.env.GD_MCTS_TRIBUTE_PINS;
  process.env.GD_MCTS_TRIBUTE_PINS = '1';
  try {
    let hits = 0;
    for (let i = 0; i < 20; i++) {
      const w = sampleWorld(g, 1, rngFactory(1000 + i)); // 我在座位1，pin 的 holder 是 0
      assert.deepEqual(validateWorld(g, 1, w), [], '约束世界必须仍然自洽');
      const has = (w.hands[0] || []).some((c) => c.id === g.__givenId);
      if (has) hits++;
    }
    assert.equal(hits, 20, '20 次采样都该把该牌钉在座位0');
  } finally {
    if (prev === undefined) delete process.env.GD_MCTS_TRIBUTE_PINS;
    else process.env.GD_MCTS_TRIBUTE_PINS = prev;
  }
});

test('S3 开关打开但我在 holder 位置：该 pin 被过滤，不产生约束', () => {
  const g = fullGame();
  const prev = process.env.GD_MCTS_TRIBUTE_PINS;
  process.env.GD_MCTS_TRIBUTE_PINS = '1';
  try {
    const w = sampleWorld(g, 0, rngFactory(7)); // 我在座位0 = holder 本人
    assert.deepEqual(validateWorld(g, 0, w), [], '仍须自洽');
    assert.equal((w.hands[0] || []).length, 0, '我不该出现在世界手牌里');
  } finally {
    if (prev === undefined) delete process.env.GD_MCTS_TRIBUTE_PINS;
    else process.env.GD_MCTS_TRIBUTE_PINS = prev;
  }
});

test('S3 动态读取：同一进程内切 env 立即生效（治理 §11.1(c)）', () => {
  const g = fullGame();
  const prev = process.env.GD_MCTS_TRIBUTE_PINS;
  try {
    delete process.env.GD_MCTS_TRIBUTE_PINS;
    let off = 0;
    for (let i = 0; i < 10; i++) {
      const w = sampleWorld(g, 1, rngFactory(2000 + i));
      if ((w.hands[0] || []).some((c) => c.id === g.__givenId)) off++;
    }
    assert.ok(off < 10, '关闭时应随机，不可能 10/10 都命中');

    process.env.GD_MCTS_TRIBUTE_PINS = '1';
    let on = 0;
    for (let i = 0; i < 10; i++) {
      const w = sampleWorld(g, 1, rngFactory(2000 + i));
      if ((w.hands[0] || []).some((c) => c.id === g.__givenId)) on++;
    }
    assert.equal(on, 10, '打开后同种子应当全部命中');
  } finally {
    if (prev === undefined) delete process.env.GD_MCTS_TRIBUTE_PINS;
    else process.env.GD_MCTS_TRIBUTE_PINS = prev;
  }
});
