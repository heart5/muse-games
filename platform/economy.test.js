// 3C-1b：酒令分经济纯函数回归测试（临时 DB，隔离生产库）。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'economy-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');

const db = (await import('./db.js')).default;
const { ECON, todayCN, dailyLoginReward, settleJiuling, getJiuling } = await import('./economy.js');

function mkUser(name) {
  const info = db.prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?,?,?)')
    .run(name, 'x', name);
  return Number(info.lastInsertRowid);
}

test('todayCN：返回服务端 UTC+8 日期串 YYYY-MM-DD', () => {
  assert.match(todayCN(), /^\d{4}-\d{2}-\d{2}$/);
});

test('dailyLoginReward：首次登录送分，同日再领不重复', () => {
  const uid = mkUser('u_daily');
  const a = dailyLoginReward(uid);
  assert.equal(a.granted, true);
  assert.equal(a.amount, ECON.DAILY_LOGIN);
  assert.equal(getJiuling(uid), ECON.DAILY_LOGIN);
  const b = dailyLoginReward(uid);
  assert.equal(b.granted, false);
  assert.equal(getJiuling(uid), ECON.DAILY_LOGIN);  // 仍是 20，没重复加
});

test('settleJiuling：头游净 +10、二游 0、三四 -10（押注回本）', () => {
  const u1 = mkUser('u1'), u2 = mkUser('u2'), u3 = mkUser('u3'), u4 = mkUser('u4');
  // 先给每人一笔起始余额，避免下限干扰
  db.prepare('UPDATE users SET jiuling=? WHERE id=?').run(100, u1);
  db.prepare('UPDATE users SET jiuling=? WHERE id=?').run(100, u2);
  db.prepare('UPDATE users SET jiuling=? WHERE id=?').run(100, u3);
  db.prepare('UPDATE users SET jiuling=? WHERE id=?').run(100, u4);
  const out = settleJiuling([
    { userId: u1, rank: 1 }, { userId: u2, rank: 2 },
    { userId: u3, rank: 3 }, { userId: u4, rank: 4 },
  ]);
  assert.equal(out.find((e) => e.userId === u1).net, 10);
  assert.equal(out.find((e) => e.userId === u2).net, 0);
  assert.equal(out.find((e) => e.userId === u3).net, -10);
  assert.equal(out.find((e) => e.userId === u4).net, -10);
  assert.equal(getJiuling(u1), 110);
  assert.equal(getJiuling(u4), 90);
});

test('settleJiuling：AI（无 userId）不参与结算', () => {
  const u = mkUser('u_real');
  db.prepare('UPDATE users SET jiuling=? WHERE id=?').run(50, u);
  settleJiuling([{ userId: u, rank: 1 }, { rank: 4 }]);  // 第二项无 userId
  assert.equal(getJiuling(u), 60);  // 只算真人那一条
});

test('settleJiuling：输家余额不低于赊账下限 FLOOR', () => {
  const u = mkUser('u_floor');
  db.prepare('UPDATE users SET jiuling=? WHERE id=?').run(ECON.FLOOR, u);
  settleJiuling([{ userId: u, rank: 4 }]);
  assert.equal(getJiuling(u), ECON.FLOOR);  // 已被下限兜住，不会更低
});
