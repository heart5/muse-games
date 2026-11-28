import { test } from 'node:test';
import assert from 'node:assert';
import { identify, canBeat } from './identify.js';
import { buildDeck, RANKS, SUITS } from './rules.js';

function card(suit, rank, dup = 0) {
  if (rank === '大') return { id: `joker_big_${dup}`, rank: '大', suit: '王', isJoker: true, isBig: true };
  if (rank === '小') return { id: `joker_small_${dup}`, rank: '小', suit: '王', isJoker: true, isBig: false };
  return { id: `${suit}${rank}_${dup}`, rank, suit, isJoker: false };
}

test('单张', () => {
  const r = identify([card('♠', 'A')], '2');
  assert.equal(r.type, 'single');
});

test('对子', () => {
  const r = identify([card('♠', 'K'), card('♥', 'K')], '2');
  assert.equal(r.type, 'pair');
});

test('级牌对子大于 A 对子', () => {
  const pairA = identify([card('♠', 'A'), card('♥', 'A')], '2');
  const pairLevel = identify([card('♠', '2'), card('♣', '2')], '2');
  assert.ok(canBeat(pairLevel, pairA));
});

test('三同张', () => {
  const r = identify([card('♠', '8'), card('♥', '8'), card('♣', '8')], '2');
  assert.equal(r.type, 'triple');
});

test('顺子 5 张', () => {
  const r = identify([
    card('♠', '4'), card('♥', '5'), card('♣', '6'), card('♦', '7'), card('♠', '8'),
  ], '2');
  assert.equal(r.type, 'straight');
});

test('顺子 23456（2 可参与）', () => {
  const r = identify([
    card('♠', '2'), card('♥', '3'), card('♣', '4'), card('♦', '5'), card('♠', '6'),
  ], '7');
  assert.equal(r?.type, 'straight');
});

test('顺子 A2345（A 当 1）', () => {
  const r = identify([
    card('♠', 'A'), card('♥', '2'), card('♣', '3'), card('♦', '4'), card('♠', '5'),
  ], '7');
  assert.equal(r?.type, 'straight');
  assert.equal(r.power, 5);   // 以 5 为大小
});

test('顺子 JQKA2 不成立（A 与 2 不相连）', () => {
  const r = identify([
    card('♠', 'J'), card('♥', 'Q'), card('♣', 'K'), card('♦', 'A'), card('♠', '2'),
  ], '7');
  assert.notEqual(r?.type, 'straight');
});

test('顺子 QKA23 不成立', () => {
  const r = identify([
    card('♠', 'Q'), card('♥', 'K'), card('♣', 'A'), card('♦', '2'), card('♠', '3'),
  ], '7');
  assert.notEqual(r?.type, 'straight');
});

test('三连对', () => {
  const r = identify([
    card('♠', '4'), card('♥', '4'), card('♣', '5'), card('♦', '5'), card('♠', '6'), card('♥', '6'),
  ], '2');
  assert.equal(r.type, 'consecutive_pairs');
});

test('钢板', () => {
  const r = identify([
    card('♠', '5'), card('♥', '5'), card('♣', '5'),
    card('♦', '6'), card('♠', '6'), card('♥', '6'),
  ], '2');
  assert.equal(r.type, 'plate');
});

test('四张炸弹压普通牌型', () => {
  const four = identify([card('♠', 'J'), card('♥', 'J'), card('♣', 'J'), card('♦', 'J')], '2');
  const triple = identify([card('♦', 'A'), card('♥', 'A'), card('♣', 'A')], '2');
  assert.equal(four.type, 'bomb');
  assert.ok(canBeat(four, triple));
});

test('同花顺大于五张炸弹', () => {
  const flush = identify([
    card('♠', '6'), card('♠', '7'), card('♠', '8'), card('♠', '9'), card('♠', '10'),
  ], '2');
  assert.equal(flush.type, 'bomb');
  assert.equal(flush.bombLevel, 5);
});

test('四大天王最大', () => {
  const r = identify([
    card('大', '大', 0), card('大', '大', 1), card('小', '小', 0), card('小', '小', 1),
  ], '2');
  assert.equal(r.type, 'four_kings');
});
