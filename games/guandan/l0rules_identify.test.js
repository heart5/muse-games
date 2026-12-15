// L0 牌型识别硬错修复回归（2026-12-15，主控审查 B1–B4）
// 独立成文件以保持 identify.test.js 恰好 67 项（check_l0_modules 门禁硬编码 67/67，
// tools/ 不在本次修改边界内，故新增回归不塞进 identify.test.js）。
import { test } from 'node:test';
import assert from 'node:assert';
import { identify, canBeat } from './identify.js';
import { LEVEL_CARD_VALUE } from './evaluation.js';

function card(suit, rank, dup = 0) {
  if (rank === '大') return { id: `joker_big_${dup}`, rank: '大', suit: '王', isJoker: true, isBig: true };
  if (rank === '小') return { id: `joker_small_${dup}`, rank: '小', suit: '王', isJoker: true, isBig: false };
  return { id: `${suit}${rank}_${dup}`, rank, suit, isJoker: false };
}

// ─────────────────────────────────────────────────────────
// L0 牌型识别硬错修复回归（2026-12-15，主控审查 B1–B4）
// 每条先失败复现，再修；口径理由见各测试注释与报告。
// ─────────────────────────────────────────────────────────

// B1：级牌炸按级牌大小参赛，不能按自然点数
test('B1 级牌炸按级牌大小参赛：级牌=9 时 9 炸压得过 K 炸', () => {
  const nineBomb = identify([
    card('♠', '9'), card('♣', '9'), card('♦', '9'), card('♥', '9'),
  ], '9');
  const kBomb = identify([
    card('♠', 'K'), card('♣', 'K'), card('♦', 'K'), card('♥', 'K'),
  ], '9');
  assert.equal(nineBomb.type, 'bomb');
  assert.equal(kBomb.type, 'bomb');
  assert.equal(nineBomb.power, LEVEL_CARD_VALUE, '级牌炸 power 取级牌值');
  assert.ok(canBeat(nineBomb, kBomb), '级牌炸应压过 K 炸（同张数比点数）');
  assert.ok(!canBeat(kBomb, nineBomb));
});

test('B1 级牌炸按级牌大小：level=2 时 2 炸压 A 炸（推翻旧「A 炸压 2 炸」）', () => {
  const lvlBomb = identify([
    card('♠', '2'), card('♣', '2'), card('♦', '2'), card('♥', '2'),
  ], '2');
  const aBomb = identify([
    card('♠', 'A'), card('♣', 'A'), card('♦', 'A'), card('♥', 'A'),
  ], '2');
  assert.equal(lvlBomb.power, LEVEL_CARD_VALUE);
  assert.ok(canBeat(lvlBomb, aBomb), '级牌炸应压 A 炸');
  assert.ok(!canBeat(aBomb, lvlBomb));
});

// B2：炸弹张数优先——8 张 > 7 张 > 6 张；同张数才比点数
test('B2 炸弹张数优先：8 张 3 炸压过 6 张 A 炸', () => {
  const a6 = identify([
    card('♠', 'A'), card('♣', 'A'), card('♦', 'A'), card('♥', 'A'),
    card('♠', 'A', 1), card('♣', 'A', 1),
  ], '2');
  const three8 = identify([
    card('♠', '3'), card('♣', '3'), card('♦', '3'), card('♥', '3'),
    card('♠', '3', 1), card('♣', '3', 1), card('♦', '3', 1), card('♥', '3', 1),
  ], '2');
  assert.equal(a6.size, 6);
  assert.equal(three8.size, 8);
  assert.ok(canBeat(three8, a6), '8 张炸应压 6 张炸（张数优先）');
  assert.ok(!canBeat(a6, three8));
});

test('B2 炸弹张数优先：7 张炸压 6 张炸，8 张炸压 7 张炸', () => {
  const mk = (rank, n) => {
    const suits = ['♠', '♣', '♦', '♥'];
    return Array.from({ length: n }, (_, i) => card(suits[i % 4], rank, Math.floor(i / 4)));
  };
  const b6 = identify(mk('4', 6), '2');
  const b7 = identify(mk('3', 7), '2');
  const b8 = identify(mk('2', 8), '9'); // level=9，2 非级牌
  assert.ok(canBeat(b7, b6), '7 张炸 > 6 张炸');
  assert.ok(canBeat(b8, b7), '8 张炸 > 7 张炸');
  assert.ok(!canBeat(b6, b8));
});

test('B2 同张数炸弹才比点数：6 张 K 炸压 6 张 3 炸', () => {
  const mk = (rank) => [
    card('♠', rank), card('♣', rank), card('♦', rank), card('♥', rank),
    card('♠', rank, 1), card('♣', rank, 1),
  ];
  const k6 = identify(mk('K'), '2');
  const t6 = identify(mk('3'), '2');
  assert.ok(canBeat(k6, t6), '同为 6 张时按点数比');
});

test('B2 张数优先不回退：同花顺压 5 张炸、6 张炸压同花顺', () => {
  const flush = identify([
    card('♠', '5'), card('♠', '6'), card('♠', '7'), card('♠', '8'), card('♠', '9'),
  ], '2');
  const bomb5 = identify([
    card('♥', '3'), card('♥', '3', 1), card('♥', '3', 2), card('♥', '3', 3), card('♦', '3'),
  ], '2');
  const bomb6 = identify([
    card('♠', '3'), card('♣', '3'), card('♦', '3'), card('♥', '3'),
    card('♠', '3', 1), card('♣', '3', 1),
  ], '2');
  assert.ok(canBeat(flush, bomb5), '同花顺(bombLevel=5) > 5 张炸(bombLevel=4)');
  assert.ok(canBeat(bomb6, flush), '6 张炸 > 同花顺');
  assert.ok(!canBeat(flush, bomb6));
});

// B3：连对识别——百搭可凭空补完整对，王不得参与
test('B3a 两张百搭补出中间新点对：44 + 66 + 2 百搭 = 445566 三连对', () => {
  const r = identify([
    card('♠', '4'), card('♣', '4'),
    card('♠', '6'), card('♣', '6'),
    card('♥', '2'), card('♥', '2', 1),
  ], '2');
  assert.ok(r, '44+66+2百搭应能补成 44 55 66 三连对');
  assert.equal(r.type, 'consecutive_pairs');
  assert.equal(r.power, 6);
});

test('B3b 44 + 55 + 2 百搭应判为三连对而非钢板', () => {
  const r = identify([
    card('♠', '4'), card('♣', '4'),
    card('♠', '5'), card('♣', '5'),
    card('♥', '2'), card('♥', '2', 1),
  ], '2');
  assert.ok(r);
  assert.equal(r.type, 'consecutive_pairs', '不能误判为钢板');
  assert.equal(r.power, 6, '百搭补最高点组成 44 55 66');
});

test('B3c 王不得进连对：22 + 33 + 一对小王 不是三连对', () => {
  const r = identify([
    card('♠', '2'), card('♣', '2'),
    card('♠', '3'), card('♣', '3'),
    card('小', '小', 0), card('小', '小', 1),
  ], '5');
  assert.notEqual(r && r.type, 'consecutive_pairs');
  assert.notEqual(r && r.type, 'plate');
});

test('B3 边界保留：正好 3 对、最大 QQ KK AA 仍成立', () => {
  const r = identify([
    card('♠', 'Q'), card('♣', 'Q'),
    card('♠', 'K'), card('♣', 'K'),
    card('♠', 'A'), card('♣', 'A'),
  ], '2');
  assert.equal(r.type, 'consecutive_pairs');
  assert.equal(r.power, 14);
});

// B4：钢板显式拒绝 joker
test('B4 钢板不得含 joker：222 + 333 + 一张小王 不是钢板', () => {
  const r = identify([
    card('♠', '2'), card('♣', '2'), card('♦', '2'),
    card('♠', '3'), card('♣', '3'), card('♦', '3'),
    card('小', '小', 0),
  ], '5');
  assert.notEqual(r && r.type, 'plate');
});

test('B4 钢板含 joker 替换一张牌也不成立', () => {
  const r = identify([
    card('♠', '2'), card('♣', '2'),
    card('♠', '3'), card('♣', '3'), card('♦', '3'),
    card('小', '小', 0),
  ], '5');
  assert.notEqual(r && r.type, 'plate');
});
