// A3：publicState().seats 下发 userId 回归测试。
// 覆盖 publicState 的两个分支：
//   1) 开局前（waiting/finished/paused 分支，game == null）
//   2) 对局中（playing 分支，game != null）
// 断言：真人座位 userId 原样下发，AI 座位为 null；两处分支都带该字段。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a3-publicstate-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');

const { Room } = await import('./lobby.js');

test('publicState 开局前分支：seats 带 userId（真人原值、AI 为 null）', () => {
  const room = new Room({ host: { id: 1001 }, aiEngine: 'v1' });
  room.sit(1001, '张三', 0);
  room.sit(1002, '李四', 2);
  room.fillWithAI(); // 座位 1、3 补 AI

  const seats = room.publicState(1001).seats;
  assert.equal(seats.length, 4);
  assert.equal(seats[0].userId, 1001);
  assert.equal(seats[2].userId, 1002);
  assert.equal(seats[1].userId, null, 'AI 座位 userId 应为 null');
  assert.equal(seats[3].userId, null, 'AI 座位 userId 应为 null');
  for (const s of seats) assert.ok('userId' in s, '每个座位都应带 userId 字段');
});

test('publicState 对局中分支：seats 带 userId（真人原值、AI 为 null）', () => {
  const room = new Room({ host: { id: 2001 }, aiEngine: 'v1' });
  room.sit(2001, '王五', 0);
  room.sit(2002, '赵六', 1);
  room.start(20261215); // 进入 playing，game != null

  const seats = room.publicState(2001).seats;
  assert.equal(seats.length, 4);
  assert.equal(seats[0].userId, 2001);
  assert.equal(seats[1].userId, 2002);
  assert.equal(seats[2].userId, null, 'AI 座位 userId 应为 null');
  assert.equal(seats[3].userId, null, 'AI 座位 userId 应为 null');
  for (const s of seats) assert.ok('userId' in s, '每个座位都应带 userId 字段');
});
