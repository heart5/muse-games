// 增长统计 / 双维身份 / 登录记录回归测试。
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import jwt from 'jsonwebtoken';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'growth-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'growth-secret-0123456789abcdef';
process.env.ADMIN_IDS = '9001';

const db = (await import('./db.js')).default;
const auth = await import('./auth.js');
const { deviceMiddleware, parseUA, readClientInfo, logLogin } = await import('./device.js');
const adminRouter = (await import('./admin.js')).default;

const app = express();
app.use(express.json());
app.use(deviceMiddleware);
app.use('/api/admin', adminRouter);
const server = http.createServer(app);
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
after(() => { try { server.close(); } catch {} });

function mkUser(name, opts = {}) {
  const info = db.prepare(
    'INSERT INTO users (username, password_hash, nickname, is_guest, is_test) VALUES (?,?,?,?,?)'
  ).run(name, 'x', name, opts.guest ? 1 : 0, opts.test ? 1 : 0);
  return Number(info.lastInsertRowid);
}
function token(uid) { return jwt.sign({ uid }, auth.SECRET, { expiresIn: '1h' }); }
async function call(p, method, uid, body, headers) {
  const h = Object.assign({}, headers || {});
  if (uid) h.Authorization = 'Bearer ' + token(uid);
  if (body) h['Content-Type'] = 'application/json';
  const r = await fetch(`http://127.0.0.1:${port}/api/admin${p}`, {
    method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined,
  });
  let data = {}; try { data = await r.json(); } catch {}
  return { status: r.status, data, setCookie: r.headers.get('set-cookie') };
}

const owner = 9001;
mkUser('g_owner', { id: owner });
const alice = mkUser('alice');
const bob = mkUser('bob', { test: true });

test('g1 muse_did Cookie 下发且 HttpOnly / SameSite', async () => {
  const r = await call('/me', 'GET', owner);
  assert.equal(r.status, 200);
  assert.ok(r.setCookie, '应下发 Set-Cookie');
  assert.match(r.setCookie, /muse_did=/);
  assert.match(r.setCookie, /HttpOnly/);
  assert.match(r.setCookie, /SameSite=Lax/);
});

test('g2 parseUA 解析浏览器与 OS', () => {
  const p = parseUA('Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36');
  assert.match(p.browser, /Chrome/);
  assert.match(p.os, /Android/);
  assert.ok(/Pixel/.test(p.device));
  const w = parseUA('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0');
  assert.equal(w.wechat, true);
  assert.match(w.os, /iOS/);
});

test('g3 readClientInfo 白名单截断与类型转换', () => {
  const info = readClientInfo({ device: { ua: 'x'.repeat(1000), dpr: '2.5', touch: 5, memory: 4, cookie_enabled: true, browser: 'Chrome 120' } });
  assert.equal(info.ua.length, 500);
  assert.equal(info.dpr, 2.5);
  assert.equal(info.touch, 5);
  assert.equal(info.memory, 4);
  assert.equal(info.cookie_enabled, 1);
  assert.equal(info.browser, 'Chrome 120');
});

test('g4 logLogin 写 login_log + user_devices 映射', () => {
  const did = 'did_alice_12345678';
  const req = {
    did, body: { device: { ua: 'Mozilla/5.0 (Windows NT 10.0) Chrome/120.0.0.0', browser: 'Chrome 120', os: 'Windows 10' } },
    headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, query: { ch: 'seed' },
  };
  logLogin(req, alice, 'password');
  const l = db.prepare('SELECT * FROM login_log WHERE uid=? ORDER BY id DESC LIMIT 1').get(alice);
  assert.ok(l);
  assert.equal(l.did, did);
  assert.equal(l.source, 'password');
  assert.equal(l.browser, 'Chrome 120');
  assert.equal(l.ip, '1.2.3.4');
  assert.equal(l.channel, 'seed');
  const dv = db.prepare('SELECT * FROM user_devices WHERE uid=? AND did=?').get(alice, did);
  assert.ok(dv);
  assert.equal(dv.browser, 'Chrome 120');
  // 同设备再登录只更新末见，不重复建映射
  logLogin(req, alice, 'password');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM user_devices WHERE uid=? AND did=?').get(alice, did).n, 1);
});

test('g5 stats 排除测试号，双维统计正确', async () => {
  // 手动造两条：普通 alice 已登，测试 bob 也登一次（logLogin 记 is_test 快照）
  logLogin({ did: 'did_bob_12345678', body: {}, headers: {}, query: {} }, bob, 'guest');
  const r = await call('/stats', 'GET', owner);
  assert.equal(r.status, 200);
  assert.equal(r.data.totals.testUsers, 1);
  assert.equal(r.data.totals.users, 2); // owner + alice（bob 被排除）
  assert.ok(r.data.today.activeUsers >= 1);
  assert.ok(r.data.today.activeDevices >= 1);
  assert.ok(Array.isArray(r.data.byDay));
});

test('g6 /logins 默认排除测试号，all=1 含测试号', async () => {
  const a = await call('/logins?all=0', 'GET', owner);
  assert.ok(a.data.logins.every((l) => !l.is_test));
  const b = await call('/logins?all=1', 'GET', owner);
  assert.ok(b.data.logins.some((l) => l.is_test));
});

test('g7 /devices 返回映射；mark-test 仅 owner 可操作且审计', async () => {
  const d = await call('/devices', 'GET', owner);
  assert.ok(d.data.devices.some((v) => v.uid === alice));
  assert.equal((await call('/mark-test', 'POST', alice, { userId: alice, isTest: true })).status, 403);
  assert.equal((await call('/mark-test', 'POST', owner, { userId: alice, isTest: true })).status, 200);
  assert.equal(db.prepare('SELECT is_test FROM users WHERE id=?').get(alice).is_test, 1);
  const au = await call('/audit', 'GET', owner);
  assert.ok(au.data.audit.some((x) => x.action === 'mark_test'));
  await call('/mark-test', 'POST', owner, { userId: alice, isTest: false });
  assert.equal(db.prepare('SELECT is_test FROM users WHERE id=?').get(alice).is_test, 0);
});
