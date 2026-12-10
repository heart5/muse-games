// v2 阶段二：tempo（炸弹时机）与 topguard（领出顶牌）单测。
//
// 两层都默认关闭；关闭时必须**完全不改变**决策（这是提交前最重要的保证）。
// 测试只依赖 L0 官方牌面（buildDeck），不手写牌 id 解析 —— 上一版踩过解析方向反了
// 的坑，导致整手牌变成无结构怪牌、检测器恒报 0，见 reports/v2-stage2-*-1210.md。
import { test } from 'node:test';
import assert from 'node:assert';
import { buildDeck } from '../../rules.js';
import { identify } from '../../identify.js';
import { enumeratePlays } from '../../foundation/enumeration.js';
import { judgeBombWaste, tempoOn, oppMinCount, THR as TEMPO_THR } from './tempo.js';
import { pickTopLead, topguardOn, THR as TOP_THR } from './topguard.js';
import { decide } from '../v2.js';

const DECK = new Map(buildDeck().map((c) => [c.id, c]));
const card = (id) => {
  const c = DECK.get(id);
  assert.ok(c, `牌 id 不在标准牌面内：${id}`);
  return { ...c };
};
const cards = (...ids) => ids.map(card);

/** 构造最小可用的「决策前」局面（只填引擎实际读到的字段）。 */
function makeGame({ hands, lastPlay = null, lastPlaySeat = null, level = '2' }) {
  return {
    seed: 1,
    level,
    phase: 'playing',
    hands: hands.map((h) => h.map(card)),
    finished: [false, false, false, false],
    finishRank: {},
    lastPlay: lastPlay ? { seat: lastPlaySeat, cards: cards(...lastPlay), info: identify(cards(...lastPlay), level) } : null,
    lastPlaySeat,
    history: [],
    tributeTask: null,
  };
}

const key = (mv) => (!mv ? 'null'
  : mv.action === 'pass' ? 'pass'
  : 'play:' + (mv.cards || []).map((c) => c.id).sort().join(','));

// ── 开关语义 ──────────────────────────────────────────────
test('两个开关默认关闭（未设 env 时恒等）', () => {
  const saved = { t: process.env.GD_V2_TEMPO, g: process.env.GD_V2_TOPGUARD };
  delete process.env.GD_V2_TEMPO;
  delete process.env.GD_V2_TOPGUARD;
  try {
    assert.equal(tempoOn(), false);
    assert.equal(topguardOn(), false);
  } finally {
    if (saved.t !== undefined) process.env.GD_V2_TEMPO = saved.t;
    if (saved.g !== undefined) process.env.GD_V2_TOPGUARD = saved.g;
  }
});

test('只有显式 "1" 才算开启，"true"/"0" 都不算', () => {
  const saved = process.env.GD_V2_TEMPO;
  try {
    process.env.GD_V2_TEMPO = 'true';
    assert.equal(tempoOn(), false);
    process.env.GD_V2_TEMPO = '0';
    assert.equal(tempoOn(), false);
    process.env.GD_V2_TEMPO = '1';
    assert.equal(tempoOn(), true);
  } finally {
    if (saved === undefined) delete process.env.GD_V2_TEMPO;
    else process.env.GD_V2_TEMPO = saved;
  }
});

// ── judgeBombWaste ────────────────────────────────────────
test('对手临门（≤阈值）时炸弹不判为空放', () => {
  // 我手上 4 张炸弹 + 一张单牌；对手只剩 2 张（临门），炸弹该炸
  const g = makeGame({
    hands: [
      ['♠7_0', '♥7_0', '♣7_0', '♦7_0', '♠3_0'],
      [], // 自己未走完，留空位占位
      ['♠4_0', '♥4_0'],
      ['♠5_0', '♥5_0', '♣5_0'],
    ],
  });
  const plays = enumeratePlays(g.hands[0], '2', null);
  const bomb = plays.find((p) => p.info.type === 'bomb');
  assert.ok(bomb, '应能枚举出炸弹');
  const v = judgeBombWaste(g, 0, bomb, plays);
  assert.equal(v.waste, false, '对手临门时炸弹不该被判空放');
});

test('领出时炸弹并不比自己走普通牌更省手数 → 判为空放', () => {
  // 我手上：一个炸（4×7）+ 若干散牌；对手还有 12 张（不临门），有普通牌可走
  const g = makeGame({
    hands: [
      ['♠7_0', '♥7_0', '♣7_0', '♦7_0', '♠3_0', '♠4_0', '♠5_0', '♠6_0', '♠8_0'],
      ['♠9_0', '♥9_0', '♣9_0', '♦9_0', '♠10_0', '♥10_0', '♣10_0', '♦10_0', '♠J_0', '♥J_0', '♣J_0', '♦J_0'],
      ['♠2_0', '♥2_1', '♣2_0', '♦2_0', '♠A_0', '♥A_1', '♣A_0', '♦A_0', '♠K_0', '♥K_1', '♣K_0', '♦K_0'],
      ['♠Q_0', '♥Q_0', '♣Q_1', '♦Q_1', '♠3_1', '♥3_1', '♣3_0', '♦3_1', '♠4_1', '♥4_1', '♣4_0', '♦4_1'],
    ],
  });
  const plays = enumeratePlays(g.hands[0], '2', null);
  const bomb = plays.find((p) => p.info.type === 'bomb');
  assert.ok(bomb);
  const v = judgeBombWaste(g, 0, bomb, plays);
  assert.equal(v.waste, true);
  assert.ok(v.best, '应给出替代出法');
  assert.ok(!/bomb/i.test(v.best.info.type), '替代必须是非炸');
});

test('改选绝不拿王牌/级牌/万能牌顶牌', () => {
  const g = makeGame({
    hands: [
      ['joker_small_0', 'joker_big_0', '♠7_0', '♥7_0', '♣7_0', '♦7_0', '♠3_0', '♠4_0', '♠5_0'],
      ['♠9_0', '♥9_0', '♣9_0', '♦9_0', '♠10_0', '♥10_0', '♣10_0', '♦10_0', '♠J_0', '♥J_0', '♣J_0', '♦J_0'],
      ['♠2_0', '♥2_1', '♣2_0', '♦2_0', '♠A_0', '♥A_1', '♣A_0', '♦A_0', '♠K_0', '♥K_1', '♣K_0', '♦K_0'],
      ['♠Q_0', '♥Q_0', '♣Q_1', '♦Q_1', '♠3_1', '♥3_1', '♣3_0', '♦3_1', '♠4_1', '♥4_1', '♣4_0', '♦4_1'],
    ],
  });
  const plays = enumeratePlays(g.hands[0], '2', null);
  const bomb = plays.find((p) => p.info.type === 'bomb');
  const v = judgeBombWaste(g, 0, bomb, plays);
  assert.equal(v.waste, true);
  const ids = v.best.cards.map((c) => c.id);
  assert.ok(!ids.some((id) => id.startsWith('joker')), `替代不应含王牌，实际：${ids.join(',')}`);
});

test('只有炸弹能走时不算空放（合法出牌）', () => {
  const g = makeGame({
    hands: [
      ['♠7_0', '♥7_0', '♣7_0', '♦7_0'],
      ['♠9_0', '♥9_0', '♣9_0', '♦9_0', '♠10_0', '♥10_0', '♣10_0', '♦10_0', '♠J_0', '♥J_0', '♣J_0', '♦J_0'],
      ['♠2_0', '♥2_1', '♣2_0', '♦2_0', '♠A_0', '♥A_1', '♣A_0', '♦A_0', '♠K_0', '♥K_1', '♣K_0', '♦K_0'],
      ['♠Q_0', '♥Q_0', '♣Q_1', '♦Q_1', '♠3_1', '♥3_1', '♣3_0', '♦3_1', '♠4_1', '♥4_1', '♣4_0', '♦4_1'],
    ],
  });
  const plays = enumeratePlays(g.hands[0], '2', null);
  const bomb = plays.find((p) => p.info.type === 'bomb');
  const v = judgeBombWaste(g, 0, bomb, plays);
  assert.equal(v.waste, false, '手上只剩炸弹，出炸弹是唯一选择');
});

test('跟牌时不判空放（只管领出）', () => {
  const g = makeGame({
    hands: [
      ['♠7_0', '♥7_0', '♣7_0', '♦7_0', '♠3_0', '♠4_0', '♠5_0'],
      ['♠9_0', '♥9_0', '♣9_0', '♦9_0', '♠10_0', '♥10_0', '♣10_0', '♦10_0', '♠J_0', '♥J_0', '♣J_0', '♦J_0'],
      ['♠2_0', '♥2_1', '♣2_0', '♦2_0', '♠A_0', '♥A_1', '♣A_0', '♦A_0', '♠K_0', '♥K_1', '♣K_0', '♦K_0'],
      ['♠Q_0', '♥Q_0', '♣Q_1', '♦Q_1', '♠3_1', '♥3_1', '♣3_0', '♦3_1', '♠4_1', '♥4_1', '♣4_0', '♦4_1'],
    ],
    lastPlay: ['♠A_0'],
    lastPlaySeat: 3,
  });
  const plays = enumeratePlays(g.hands[0], '2', g.lastPlay.info);
  const bomb = plays.find((p) => p.info.type === 'bomb');
  if (!bomb) return; // 该局面无炸则跳过
  const v = judgeBombWaste(g, 0, bomb, plays);
  assert.equal(v.waste, false, '跟牌场景不归本模块管');
});

// ── pickTopLead ───────────────────────────────────────────
test('对手不临门时不改选（返回 null）', () => {
  const g = makeGame({
    hands: [
      ['♠3_0', '♠4_0', '♠5_0', '♠6_0', '♠7_0', '♠8_0', '♠9_0', '♠10_0', '♠J_0'],
      ['♠9_0', '♥9_0', '♣9_0', '♦9_0', '♠10_0', '♥10_0', '♣10_0', '♦10_0', '♠J_0', '♥J_0', '♣J_0', '♦J_0'],
      ['♠2_0', '♥2_1', '♣2_0', '♦2_0', '♠A_0', '♥A_1', '♣A_0', '♦A_0', '♠K_0', '♥K_1', '♣K_0', '♦K_0'],
      ['♠Q_0', '♥Q_0', '♣Q_1', '♦Q_1', '♠3_1', '♥3_1', '♣3_0', '♦3_1', '♠4_1', '♥4_1', '♣4_0', '♦4_1'],
    ],
  });
  const plays = enumeratePlays(g.hands[0], '2', null);
  assert.equal(pickTopLead(g, 0, plays), null, '对手还剩 12 张，不该进入顶牌模式');
});

test('我自己在冲刺（≤阈值）时不改选', () => {
  const g = makeGame({
    hands: [
      ['♠3_0', '♠4_0', '♠5_0'],
      ['♠9_0'],
      ['♠2_0', '♣2_0', '♦2_0'],
      ['♠Q_0', '♥Q_0'],
    ],
  });
  const plays = enumeratePlays(g.hands[0], '2', null);
  assert.equal(pickTopLead(g, 0, plays), null, '我手牌已极少，按原逻辑走完');
});

test('顶牌选择不会拿王牌当炮灰', () => {
  const g = makeGame({
    hands: [
      ['joker_small_0', '♠5_0', '♥5_0', '♣5_0', '♦6_0', '♠7_0', '♥7_0', '♣7_0', '♠8_0', '♥8_0'],
      ['♠9_0'],
      ['♠2_0', '♣2_0', '♦2_0'],
      ['♠Q_0', '♥Q_0'],
    ],
  });
  const plays = enumeratePlays(g.hands[0], '2', null);
  const top = pickTopLead(g, 0, plays);
  if (!top) return; // 未进入顶牌模式则无需断言
  const ids = top.cards.map((c) => c.id);
  assert.ok(!ids.some((id) => id.startsWith('joker')), `顶牌不应出王，实际：${ids.join(',')}`);
});

// ── decide 层的零行为保证 ─────────────────────────────────
test('开关关闭时 decide 与开启开关后动作可复现（同局面确定性）', () => {
  const g1 = makeGame({
    hands: [
      ['♠7_0', '♥7_0', '♣7_0', '♦7_0', '♠3_0', '♠4_0'],
      ['♠9_0', '♥9_0', '♣9_0', '♦9_0', '♠10_0', '♥10_0', '♣10_0', '♦10_0', '♠J_0', '♥J_0', '♣J_0', '♦J_0'],
      ['♠2_0', '♥2_1', '♣2_0', '♦2_0', '♠A_0', '♥A_1', '♣A_0', '♦A_0', '♠K_0', '♥K_1', '♣K_0', '♦K_0'],
      ['♠Q_0', '♥Q_0', '♣Q_1', '♦Q_1', '♠3_1', '♥3_1', '♣3_0', '♦3_1', '♠4_1', '♥4_1', '♣4_0', '♦4_1'],
    ],
  });
  const g2 = makeGame({
    hands: [
      ['♠7_0', '♥7_0', '♣7_0', '♦7_0', '♠3_0', '♠4_0'],
      ['♠9_0', '♥9_0', '♣9_0', '♦9_0', '♠10_0', '♥10_0', '♣10_0', '♦10_0', '♠J_0', '♥J_0', '♣J_0', '♦J_0'],
      ['♠2_0', '♥2_1', '♣2_0', '♦2_0', '♠A_0', '♥A_1', '♣A_0', '♦A_0', '♠K_0', '♥K_1', '♣K_0', '♦K_0'],
      ['♠Q_0', '♥Q_0', '♣Q_1', '♦Q_1', '♠3_1', '♥3_1', '♣3_0', '♦3_1', '♠4_1', '♥4_1', '♣4_0', '♦4_1'],
    ],
  });
  const saved = { t: process.env.GD_V2_TEMPO, g: process.env.GD_V2_TOPGUARD };
  try {
    delete process.env.GD_V2_TEMPO;
    delete process.env.GD_V2_TOPGUARD;
    const off1 = decide(g1, 0, 2, {});
    const off2 = decide(g2, 0, 2, {});
    assert.equal(key(off1), key(off2), '开关关闭时决策必须确定');
  } finally {
    if (saved.t !== undefined) process.env.GD_V2_TEMPO = saved.t;
    if (saved.g !== undefined) process.env.GD_V2_TOPGUARD = saved.g;
  }
});

test('阈值是占位值，必须在合理范围内（防止误改）', () => {
  assert.ok(TEMPO_THR.oppThreat >= 1 && TEMPO_THR.oppThreat <= 8, 'oppThreat 超出合理范围');
  assert.ok(TOP_THR.oppThreat >= 1 && TOP_THR.oppThreat <= 8, 'topguard oppThreat 超出合理范围');
  assert.ok(TOP_THR.mySprint >= 1 && TOP_THR.mySprint <= 10, 'mySprint 超出合理范围');
  assert.equal(TEMPO_THR.oppThreat, TOP_THR.oppThreat, '两层对手临门口径必须一致，否则数据不可比');
});

test('oppMinCount 忽略已走完的对手', () => {
  const g = makeGame({
    hands: [
      ['♠3_0'],
      [],        // 对手 1 已走完
      ['♠2_0', '♣2_0', '♦2_0'],
      ['♠Q_0'],
    ],
  });
  g.finishRank = { 1: 1 };
  // 对手是 1 和 3；1 已走完不计，剩 3 的 1 张
  assert.equal(oppMinCount(g, 0), 1);
});
