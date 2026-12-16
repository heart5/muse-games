import { test } from 'node:test';
import assert from 'node:assert';
import { scoreDeltas, scoreDeltaFor } from './scoring.js';

// 零和积分规则：赢队头游+3/队友+1；输队名次靠前−1、靠后−3。总和恒为 0。
const ZERO_SUM = (d) => Object.values(d).reduce((a, b) => a + b, 0);

test('scoreDeltas：头游+3 队友+1 第二−1 末游−3（总和0）', () => {
  const game = {
    finishRank: { 0: 1, 1: 2, 2: 3, 3: 4 },
    result: { winnerSeat: 0 },
  };
  const d = scoreDeltas(game);
  assert.equal(d[0], 3);   // 头游
  assert.equal(d[2], 1);   // 队友（0+2）
  assert.equal(d[1], -1);  // 第二名（输队靠前）
  assert.equal(d[3], -3);  // 末游
  assert.equal(ZERO_SUM(d), 0);
});

test('scoreDeltas：头游队友是第二名（双上）队友仍+1，输队按名次−1/−3', () => {
  const game = {
    finishRank: { 0: 1, 2: 2, 1: 3, 3: 4 },
    result: { winnerSeat: 0 },
  };
  const d = scoreDeltas(game);
  assert.equal(d[0], 3);
  assert.equal(d[2], 1);
  assert.equal(d[1], -1);  // 第三名（输队靠前）
  assert.equal(d[3], -3);
  assert.equal(ZERO_SUM(d), 0);
});

test('scoreDeltas：头游队友末游（up=1）队友仍+1，总和0', () => {
  const game = {
    finishRank: { 0: 1, 2: 4, 1: 2, 3: 3 },
    result: { winnerSeat: 0 },
  };
  const d = scoreDeltas(game);
  assert.equal(d[0], 3);
  assert.equal(d[2], 1);
  assert.equal(d[1], -1);
  assert.equal(d[3], -3);
  assert.equal(ZERO_SUM(d), 0);
});

test('scoreDeltas：赢家是奇数座位也零和', () => {
  const game = {
    finishRank: { 0: 4, 1: 1, 2: 2, 3: 3 },
    result: { winnerSeat: 1 },
  };
  const d = scoreDeltas(game);
  assert.equal(d[1], 3);   // 头游
  assert.equal(d[3], 1);   // 队友
  assert.equal(d[2], -1);  // 第二（输队靠前）
  assert.equal(d[0], -3);  // 末游
  assert.equal(ZERO_SUM(d), 0);
});

test('scoreDeltas：缺失 winnerSeat 时全 0（不误算）', () => {
  const game = { finishRank: { 0: 1, 1: 2, 2: 3, 3: 4 } };
  const d = scoreDeltas(game);
  for (const s of [0, 1, 2, 3]) assert.equal(d[s], 0);
});

test('scoreDeltaFor：单座位取值与 scoreDeltas 一致', () => {
  const game = {
    finishRank: { 0: 1, 1: 2, 2: 3, 3: 4 },
    result: { winnerSeat: 0 },
  };
  const d = scoreDeltas(game);
  assert.equal(scoreDeltaFor(game, 0), d[0]);
  assert.equal(scoreDeltaFor(game, 3), d[3]);
  assert.equal(scoreDeltaFor(game, 99), 0);
});
