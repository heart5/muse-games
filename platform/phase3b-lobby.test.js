// 第三阶段 3B：断点续局增强的 Lobby 层回归测试。
// B1 activeRoomFor：按账号定位我仍在座且未结束的房间（封盘优先）。
// B3 publicState.seats.connected：断线感知展示字段。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phase3b-lobby-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');

const { Lobby } = await import('./lobby.js');

test('B1 activeRoomFor：找不到时返回 null', () => {
  const lb = new Lobby();
  assert.equal(lb.activeRoomFor(9999), null);
  assert.equal(lb.activeRoomFor(null), null);
});

test('B1 activeRoomFor：封盘房优先于进行中房，返回轻量坐标', () => {
  const lb = new Lobby();
  const playing = lb.create({ host: { id: 8100 } });
  playing.sit(8100, '我', 0);
  playing.start(20261217);
  playing.status = 'playing';

  const paused = lb.create({ host: { id: 8100 } });
  paused.sit(8100, '我', 0);
  paused.start(20261218);
  paused.status = 'paused';
  paused.pausedAt = Date.now() - 60000;

  const active = lb.activeRoomFor(8100);
  assert.ok(active, '应找到我的房');
  assert.equal(active.id, paused.id, '封盘房优先');
  assert.equal(active.paused, true);
  assert.equal(active.status, 'paused');
  assert.ok('roundNo' in active && 'level' in active, '回执带进度坐标');
  assert.equal(active.pausedAt, paused.pausedAt);
});

test('B1 activeRoomFor：不在座的用户不算他的局', () => {
  const lb = new Lobby();
  const room = lb.create({ host: { id: 8200 } });
  room.sit(8200, '我', 0);
  room.start(20261217);
  assert.equal(lb.activeRoomFor(9999), null, ' stranger 不应看到别人的局');
});

test('B3 publicState 两分支 seats 带 connected', () => {
  const lb = new Lobby();
  // 开局前分支
  const waiting = lb.create({ host: { id: 8300 } });
  waiting.sit(8300, '真人', 0);
  let seats = waiting.publicState(8300).seats;
  assert.ok(seats[0].connected === true, '在座真人默认在线');
  waiting.seats[0].connected = false;
  seats = waiting.publicState(8300).seats;
  assert.equal(seats[0].connected, false, '断线后下发 false');

  // 对局中分支：AI 恒在线
  const playing = lb.create({ host: { id: 8400 } });
  playing.sit(8400, '真人', 0);
  playing.start(20261217);
  seats = playing.publicState(8400).seats;
  const humanSeat = playing.seatOf(8400);
  assert.equal(seats[humanSeat].connected, true);
  for (const s of seats) if (s.isAI) assert.equal(s.connected, true, 'AI 恒在线');
  playing.seats[humanSeat].connected = false;
  assert.equal(playing.publicState(8400).seats[humanSeat].connected, false);
});
