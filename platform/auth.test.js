// requireAuth 统一鉴权中间件最小测试。
// 重点验证：带 sid 但会话已失效的 token 会被拦——这是 /api/me 改走 requireAuth 后
// 新增的正确行为（旧版 /api/me 自己验 JWT，忽略 sid，会错误放行）。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import express from 'express';
import http from 'node:http';

// 隔离数据库：在任何 import 之前设置 DB_PATH，避免碰真实数据
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'test-secret-for-auth-middleware-0123456789abcdef';

const { requireAuth, SECRET, recordSession, default: authRouter } = await import('./auth.js');
const db = (await import('./db.js')).default;

// 造一个测试用户（requireAuth 只查 sessions 表校验 sid，用户表仅为 /me 后续查询用）
const info = db.prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?,?,?)').run('tester', 'x', '测试');
const uid = Number(info.lastInsertRowid);

function makeReq(token) {
  return { headers: token ? { authorization: `Bearer ${token}` } : {} };
}
function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
  };
}
function sign(payload) {
  return jwt.sign(payload, SECRET, { expiresIn: '1h' });
}

test('requireAuth：无 token → 401', () => {
  const req = makeReq(null), res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test('requireAuth：无效 token → 401', () => {
  const req = makeReq('garbage.token.here'), res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
});

test('requireAuth：有效 token 无 sid → 放行（兼容老 token）', () => {
  const req = makeReq(sign({ uid })), res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.uid, uid);
  assert.equal(req.sessionId, null);
});

test('requireAuth：有效 token + 有效 sid → 放行', () => {
  const sid = 'valid-session-1';
  recordSession(uid, sid, { headers: { 'user-agent': 'test' } });
  const req = makeReq(sign({ uid, sid })), res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(req.sessionId, sid);
});

test('requireAuth：有效 token + 失效 sid → 401（/api/me 走中间件后新增的拦截）', () => {
  const req = makeReq(sign({ uid, sid: 'session-not-in-db' })), res = makeRes();
  let nextCalled = false;
  requireAuth(req, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 401);
  assert.equal(nextCalled, false);
  assert.equal(req.uid, undefined);
});

// ── 游客一键试玩 / 转正：走真实 Express 路由（含 express.json 与 requireAuth） ──
const app = express();
app.use(express.json());
app.use('/api/auth', authRouter);
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

async function call(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

test('guest：创建成功、is_guest=1、token 能过 requireAuth（GET /api/auth/me）', async () => {
  const r = await call('POST', '/api/auth/guest');
  assert.equal(r.status, 200);
  assert.match(r.body.user.username, /^guest_[0-9a-f]{8}$/);
  assert.match(r.body.user.nickname, /^游客/);
  assert.ok(r.body.token, '应返回 token');
  const row = db.prepare('SELECT is_guest FROM users WHERE id = ?').get(r.body.user.id);
  assert.equal(Number(row.is_guest), 1);
  const me = await call('GET', '/api/auth/me', undefined, r.body.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.id, r.body.user.id);
});

test('claim：未带 token → 401', async () => {
  const r = await call('POST', '/api/auth/claim', { nickname: 'x', password: '123456' });
  assert.equal(r.status, 401);
});

test('claim：成功 → is_guest=0，返回新 token 可用，新用户名+新密码能走通 /login', async () => {
  const g = await call('POST', '/api/auth/guest');
  const uid2 = g.body.user.id;
  const newName = 'claimed_' + Math.random().toString(36).slice(2, 8);
  const r = await call(
    'POST',
    '/api/auth/claim',
    { username: newName, nickname: '正式玩家', password: 'pw123456' },
    g.body.token
  );
  assert.equal(r.status, 200);
  assert.ok(r.body.token, '应返回新 token');
  assert.equal(r.body.user.username, newName);
  assert.equal(Number(r.body.user.is_guest), 0);
  const row = db.prepare('SELECT is_guest FROM users WHERE id = ?').get(uid2);
  assert.equal(Number(row.is_guest), 0);
  // 新 token 可用（旧 token 因换了 sid 也应仍可用；这里只验证新 token 必须是好的）
  const me = await call('GET', '/api/auth/me', undefined, r.body.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.username, newName);
  // 新用户名 + 新密码能登录
  const login = await call('POST', '/api/auth/login', { username: newName, password: 'pw123456' });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.id, uid2);
});

test('claim：传了重复用户名 → 409', async () => {
  const g = await call('POST', '/api/auth/guest');
  const r = await call(
    'POST',
    '/api/auth/claim',
    { username: 'tester', nickname: '撞名', password: 'pw123456' },
    g.body.token
  );
  assert.equal(r.status, 409);
});

test('claim：二次 claim（已转正）→ 400', async () => {
  const g = await call('POST', '/api/auth/guest');
  const first = await call(
    'POST',
    '/api/auth/claim',
    { nickname: '第一次', password: 'pw123456' },
    g.body.token
  );
  assert.equal(first.status, 200);
  const second = await call(
    'POST',
    '/api/auth/claim',
    { nickname: '第二次', password: 'pw654321' },
    first.body.token
  );
  assert.equal(second.status, 400);
});

// 清理临时库
test.after(() => {
  try { server.close(); } catch {}
  try { db.close(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
