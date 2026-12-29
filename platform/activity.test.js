// 管理后台活动日志与信息丰富化回归测试：
// activity_log 写入/脱敏、登录失败与安全拒绝、/activity /audit /events /stats.matches/funnel、
// /players /rooms /devices 新字段与分页。
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'activity-secret-0123456789abcdef';
process.env.ADMIN_IDS = '7001';

const db = (await import('./db.js')).default;
const auth = await import('./auth.js');
const { recordActivity, safeDetail } = await import('./activity.js');
const adminRouter = (await import('./admin.js')).default;
const deviceMiddleware = (await import('./device.js')).deviceMiddleware;

const app = express();
app.use(express.json());
app.use(deviceMiddleware);
app.use('/api/auth', auth.default);
app.use('/api/account', (await import('./account.js')).default);
app.use('/api/admin', adminRouter);
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
after(() => { try { server.close(); } catch { /* ignore */ } });

function token(uid) { return jwt.sign({ uid }, auth.SECRET, { expiresIn: '1h' }); }
async function call(pathname, method, uid, body, headers = {}) {
  const h = Object.assign({}, headers);
  if (uid) h.Authorization = 'Bearer ' + token(uid);
  if (body) h['Content-Type'] = 'application/json';
  const r = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: method || 'GET', headers: h, body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await r.json(); } catch {}
  return { status: r.status, data };
}

const owner = 7001;
db.prepare('INSERT INTO users (id, username, password_hash, nickname, role) VALUES (?,?,?,?,?)')
  .run(owner, 'act_owner', 'x', '主人', 'player');
const passHash = await bcrypt.hash('pass1234', 4);
const u1 = Number(db.prepare(
  'INSERT INTO users (username, password_hash, nickname, email, jiuling) VALUES (?,?,?,?,?)'
).run('act_one', passHash, '牌友一', 'a1@example.com', 40).lastInsertRowid);
const u2 = Number(db.prepare(
  'INSERT INTO users (username, password_hash, nickname, created_at, last_login) VALUES (?,?,?,?,?)'
).run('act_two', passHash, '牌友二', '2026-12-01 00:00:00', '2026-12-20 00:00:00').lastInsertRowid);
db.prepare('INSERT INTO users (username, password_hash, nickname, is_test) VALUES (?,?,?,1)')
  .run('act_test', passHash, '测试号');

test('act1 safeDetail 剔除敏感键并截断；recordActivity 永不抛错', () => {
  const s = safeDetail({ username: 'abc', password: 'secret', code: '123456', note: 'ok', email: 'a@b.c' });
  assert.ok(s && !/secret|123456|a@b\.c/.test(s));
  assert.match(s, /abc/);
  assert.match(s, /ok/);
  assert.equal(safeDetail({ self: 'x' }), '{"self":"x"}');
  const cyc = {}; cyc.self = cyc;
  assert.equal(safeDetail(cyc), null);
  const before = db.prepare('SELECT COUNT(*) n FROM activity_log').get().n;
  assert.doesNotThrow(() => recordActivity('room_create', { detail: cyc }));
  assert.equal(db.prepare('SELECT COUNT(*) n FROM activity_log').get().n, before + 1);
});

test('act2 登录失败与封禁拒绝进 activity_log，成功登录不重复写', async () => {
  const before = db.prepare("SELECT COUNT(*) n FROM activity_log WHERE action IN ('login_failed','login_banned')").get().n;
  const noUser = await call('/api/auth/login', 'POST', null, { username: 'nobody', password: 'x' });
  assert.equal(noUser.status, 401);
  const badPass = await call('/api/auth/login', 'POST', null, { username: 'act_one', password: 'wrong' });
  assert.equal(badPass.status, 401);
  db.prepare('UPDATE users SET banned = 1 WHERE id = ?').run(u2);
  const banned = await call('/api/auth/login', 'POST', null, { username: 'act_two', password: 'pass1234' });
  assert.equal(banned.status, 403);
  db.prepare('UPDATE users SET banned = 0 WHERE id = ?').run(u2);
  const ok = await call('/api/auth/login', 'POST', null, { username: 'act_one', password: 'pass1234' });
  assert.equal(ok.status, 200);
  const rows = db.prepare("SELECT * FROM activity_log WHERE action IN ('login_failed','login_banned') ORDER BY id").all();
  assert.ok(rows.length >= before + 3);
  assert.ok(rows.some((r) => r.action === 'login_failed' && /no_user/.test(r.detail || '')));
  assert.ok(rows.some((r) => r.action === 'login_failed' && /bad_password/.test(r.detail || '')));
  assert.ok(rows.some((r) => r.action === 'login_banned' && Number(r.actor_id) === u2));
});

test('act3 改昵称/改密码/踢设备/验证码失败写活动日志且脱敏', async () => {
  const nick = await call('/api/account/me/nickname', 'PATCH', u1, { nickname: '新昵称' });
  assert.equal(nick.status, 200);
  const row = db.prepare("SELECT * FROM activity_log WHERE action='nickname_change' ORDER BY id DESC LIMIT 1").get();
  assert.equal(Number(row.actor_id), u1);
  assert.match(row.detail, /牌友一/);
  assert.match(row.detail, /新昵称/);
  const badOld = await call('/api/account/me/password', 'PATCH', u1, { oldPassword: 'wrong', newPassword: 'newpass1' });
  assert.equal(badOld.status, 401);
  const badCode = await call('/api/account/me/email', 'POST', u1, { email: 'a1@example.com', code: '000000' });
  assert.equal(badCode.status, 400);
  const fails = db.prepare("SELECT * FROM activity_log WHERE action='email_code_verify_failed'").all();
  assert.equal(fails.length, 1);
  assert.match(fails[0].detail, /"reason":"not_found"/);
  assert.ok(!/a1@example\.com/.test(fails[0].detail || ''));
});

test('act4 /activity 分类筛选、搜索、分页与 actions 列表', async () => {
  recordActivity('room_create', { actorId: u1, targetType: 'room', targetId: 'room_9', detail: { level: '2' } });
  recordActivity('match_finish', { actorType: 'system', targetType: 'match', targetId: '123', detail: { roomId: 'room_9' } });
  const r = await call('/api/admin/activity?category=room&limit=10', 'GET', owner);
  assert.equal(r.status, 200);
  assert.ok(r.data.activities.some((a) => a.action === 'room_create' && a.target_id === 'room_9'));
  assert.ok(r.data.activities.every((a) => a.action.startsWith('room_')));
  assert.ok(r.data.actions.includes('login_failed'));
  const m = await call('/api/admin/activity?category=match', 'GET', owner);
  assert.ok(m.data.activities.some((a) => a.action === 'match_finish'));
  const q = await call('/api/admin/activity?q=room_9', 'GET', owner);
  assert.ok(q.data.total >= 2);
  const p = await call('/api/admin/activity?limit=1&offset=0', 'GET', owner);
  assert.equal(p.data.activities.length, 1);
  assert.equal(p.data.limit, 1);
});

test('act5 /audit 审计 detail 含 before/after/ip 且支持筛选分页', async () => {
  const ban = await call('/api/admin/ban', 'POST', owner, { userId: u1 });
  assert.equal(ban.status, 200);
  const r = await call('/api/admin/audit?action=ban&limit=10', 'GET', owner);
  assert.equal(r.status, 200);
  assert.ok(r.data.audit.length >= 1);
  const a = r.data.audit[0];
  assert.equal(a.action, 'ban');
  const d = JSON.parse(a.detail);
  assert.ok('before' in d && 'after' in d && 'ip' in d);
  assert.ok(r.data.actions.includes('ban'));
  await call('/api/admin/unban', 'POST', owner, { userId: u1 });
});

test('act6 /stats 含 matches 与 funnel；/players /rooms /devices 新字段与分页', async () => {
  const st = await call('/api/admin/stats', 'GET', owner);
  assert.equal(st.status, 200);
  assert.ok(st.data.matches && typeof st.data.matches.total === 'number');
  assert.ok('avgDurationSec' in st.data.matches && 'completionRate' in st.data.matches);
  assert.ok(st.data.funnel && typeof st.data.funnel.launch === 'number');
  assert.equal(st.data.funnel.users, 3); // owner + u1 + u2，排除测试号

  const pl = await call('/api/admin/players?limit=1&offset=0', 'GET', owner);
  assert.equal(pl.status, 200);
  assert.equal(pl.data.players.length, 1);
  assert.ok(pl.data.total >= 3);
  const p1 = pl.data.players[0];
  assert.ok('avatar' in p1 && 'jiuling' in p1 && 'created_at' in p1);
  assert.ok('login_count' in p1 && 'match_count' in p1 && 'win_count' in p1);
  assert.ok('first_source' in p1 && 'last_seen_ts' in p1);
  const byName = await call('/api/admin/players?q=act_one', 'GET', owner);
  assert.equal(byName.data.players[0].email_masked, 'a1***@example.com');
  assert.equal(byName.data.players[0].email, undefined);
  assert.equal(byName.data.players[0].password_hash, undefined);

  const rm = await call('/api/admin/rooms', 'GET', owner);
  assert.equal(rm.status, 200);
  assert.ok(Array.isArray(rm.data.rooms));

  const dv = await call('/api/admin/devices?limit=10', 'GET', owner);
  assert.equal(dv.status, 200);
  assert.ok('total' in dv.data && 'limit' in dv.data);
  const ev = await call('/api/admin/events', 'GET', owner);
  assert.equal(ev.status, 200);
  assert.ok(Array.isArray(ev.data.events) && 'total' in ev.data);
});
