// 管理 API 鉴权与操作回归测试：权限边界、封禁/解封、增减 admin、公告、审计。
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adminapi-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'adminapi-secret-0123456789abcdef';
process.env.ADMIN_IDS = '5001';

const db = (await import('./db.js')).default;
const auth = await import('./auth.js');
const adminRouter = (await import('./admin.js')).default;

const app = express();
app.use(express.json());
app.use('/api/admin', adminRouter);
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
after(() => { try { server.close(); } catch { /* ignore */ } });

function makeUser(name, opts = {}) {
  if (opts.id) {
    db.prepare('INSERT INTO users (id, username, password_hash, nickname, role, banned) VALUES (?,?,?,?,?,?)')
      .run(opts.id, name, 'x', name, opts.role || 'player', opts.banned ? 1 : 0);
    return opts.id;
  }
  const info = db.prepare(
    'INSERT INTO users (username, password_hash, nickname, role, banned) VALUES (?,?,?,?,?)'
  ).run(name, 'x', name, opts.role || 'player', opts.banned ? 1 : 0);
  return Number(info.lastInsertRowid);
}
function token(uid) { return jwt.sign({ uid }, auth.SECRET, { expiresIn: '1h' }); }
async function call(path, method, uid, body) {
  const headers = uid ? { Authorization: 'Bearer ' + token(uid) } : {};
  if (body) headers['Content-Type'] = 'application/json';
  const r = await fetch(`http://127.0.0.1:${port}/api/admin${path}`, {
    method: method || 'GET', headers, body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch (e) {}
  return { status: r.status, data };
}

const owner = 5001;
makeUser('api_owner', { id: owner });   // owner 的 uid 写进 env，DB 里也要有这个用户
const adminUser = makeUser('api_admin', { role: 'admin' });
const player = makeUser('api_player');

test('api1 未登录 / 普通玩家访问管理接口被拒', async () => {
  assert.equal((await call('/players')).status, 401);
  const r = await call('/players', 'GET', player);
  assert.equal(r.status, 403);
  assert.match(r.data.error, /管理员/);
});

test('api2 owner 与 admin 都能读玩家列表；列表不含 password_hash', async () => {
  const ro = await call('/players', 'GET', owner);
  assert.equal(ro.status, 200);
  assert.ok(ro.data.players.length >= 3);
  assert.equal(ro.data.players[0].password_hash, undefined);
  const ra = await call('/players', 'GET', adminUser);
  assert.equal(ra.status, 200);
});

test('api3 封禁/解封玩家；owner 不可封；不可封自己', async () => {
  assert.equal((await call('/ban', 'POST', adminUser, { userId: player })).status, 200);
  assert.equal(auth.isBanned(player), true);
  assert.equal((await call('/unban', 'POST', adminUser, { userId: player })).status, 200);
  assert.equal(auth.isBanned(player), false);
  assert.equal((await call('/ban', 'POST', adminUser, { userId: owner })).status, 403);
  assert.equal((await call('/ban', 'POST', adminUser, { userId: adminUser })).status, 403);
});

test('api4 增减 admin 仅 owner 可用；admin 自提权被拒', async () => {
  assert.equal((await call('/grant-admin', 'POST', adminUser, { userId: player })).status, 403);
  assert.equal((await call('/grant-admin', 'POST', owner, { userId: player })).status, 200);
  assert.equal(auth.isAdmin(player), true);
  assert.equal((await call('/revoke-admin', 'POST', owner, { userId: player })).status, 200);
  assert.equal(auth.isAdmin(player), false);
  // owner 自身不可被改 role
  assert.equal((await call('/revoke-admin', 'POST', owner, { userId: owner })).status, 403);
});

test('api5 公告读写 + 审计记录', async () => {
  assert.equal((await call('/announcement', 'PUT', adminUser, { content: '今晚开房' })).status, 200);
  const ra = await call('/announcement', 'GET', adminUser);
  assert.equal(ra.data.content, '今晚开房');
  const audit = await call('/audit', 'GET', owner);
  assert.equal(audit.status, 200);
  assert.ok(audit.data.audit.some((a) => a.action === 'set_announcement'));
  assert.ok(audit.data.audit.some((a) => a.action === 'ban'));
});

test('api6 被封禁的管理者失去管理权限', async () => {
  const a2 = makeUser('api_admin_ban', { role: 'admin' });
  db.prepare('UPDATE users SET banned = 1 WHERE id = ?').run(a2);
  const r = await call('/players', 'GET', a2);
  assert.equal(r.status, 403);
});
