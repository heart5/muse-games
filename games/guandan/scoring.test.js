import { test } from 'node:test';
import assert from 'node:assert';
import { scoreDeltas, scoreDeltaFor } from './scoring.js';

// 积分规则（唯一事实源）：头游+3 / 队友+2 / 第二-1 / 其余-2。
test('scoreDeltas：头游+3 队友+2 第二-1 其余-2', () => {
  // 头游=0，队友=2；第二名=1，末游=3
  const game = {
    finishRank: { 0: 1, 1: 2, 2: 3, 3: 4 },
    result: { winnerSeat: 0 },
  };
  const d = scoreDeltas(game);
  assert.equal(d[0], 3); // 头游
  assert.equal(d[2], 2); // 队友（0+2）
  assert.equal(d[1], -1); // 第二名
  assert.equal(d[3], -2); // 末游
});

test('scoreDeltas：头游队友是第二名时（双上）队友+2、对方-1/-2', () => {
  const game = {
    finishRank: { 0: 1, 2: 2, 1: 3, 3: 4 },
    result: { winnerSeat: 0 },
  };
  const d = scoreDeltas(game);
  assert.equal(d[0], 3);
  assert.equal(d[2], 2); // 队友第二，仍是 +2
  assert.equal(d[1], -2); // 第三名
  assert.equal(d[3], -2); // 末游（同第三）
});

test('scoreDeltas：头游+队友末游（up=1 场景）队友仍 +2', () => {
  const game = {
    finishRank: { 0: 1, 2: 4, 1: 2, 3: 3 },
    result: { winnerSeat: 0 },
  };
  const d = scoreDeltas(game);
  assert.equal(d[0], 3);
  assert.equal(d[2], 2); // 队友虽是末游，阵营胜，仍 +2
  assert.equal(d[1], -1);
  assert.equal(d[3], -2);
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
