// requireAuth 统一鉴权中间件最小测试。
// 重点验证：带 sid 但会话已失效的 token 会被拦——这是 /api/me 改走 requireAuth 后
// 新增的正确行为（旧版 /api/me 自己验 JWT，忽略 sid，会错误放行）。
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';

// 隔离数据库：在任何 import 之前设置 DB_PATH，避免碰真实数据
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'test-secret-for-auth-middleware-0123456789abcdef';

const { requireAuth, SECRET, recordSession } = await import('./auth.js');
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

// 清理临时库
test.after(() => {
  try { db.close(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
