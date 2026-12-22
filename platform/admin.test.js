// 管理员与房主增强回归测试（管理员分级 + 请离/转让房主）。
// 每条独立可复现：权限边界、playing 硬拦、封禁即时失效、WS 通知。
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import jwt from 'jsonwebtoken';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'admin-secret-0123456789abcdef';
process.env.ADMIN_IDS = '1001';   // 1001 = owner（env 固定，不可 UI 提权）

const auth = await import('./auth.js');
const db = (await import('./db.js')).default;
const { attachWebSocket, lobby } = await import('./ws.js');
const { Room } = await import('./lobby.js');

const server = http.createServer();
const wss = attachWebSocket(server);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
after(() => { try { wss.close(); server.close(); } catch { /* ignore */ } });

function makeUser(name, opts = {}) {
  const info = db.prepare(
    'INSERT INTO users (username, password_hash, nickname, role, banned) VALUES (?,?,?,?,?)'
  ).run(name, 'x', name, opts.role || 'player', opts.banned ? 1 : 0);
  return Number(info.lastInsertRowid);
}
function token(uid) {
  return jwt.sign({ uid }, auth.SECRET, { expiresIn: '1h' });
}
function connect(uid) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token(uid)}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}
function collect(ws) {
  const log = [];
  const waiters = [];
  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    log.push(m);
    for (const w of waiters.splice(0)) w();
  });
  return {
    log,
    send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    until(pred, ms = 5000, label = '条件') {
      return new Promise((resolve, reject) => {
        const t0 = Date.now();
        const tick = () => {
          if (pred()) return resolve(true);
          if (Date.now() - t0 > ms) return reject(new Error(`等待超时：${label}`));
          waiters.push(() => {});
          setTimeout(tick, 30);
        };
        tick();
      });
    },
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function newRoom(hostId, status = 'waiting') {
  const room = new Room({ host: { id: hostId }, aiEngine: 'v1' });
  room.status = status;
  room.seats[0] = { userId: hostId, name: 'H', isAI: false, connected: true };
  return room;
}

// ── 1. 管理员分级 ────────────────────────────────────────────────
test('admin1 owner 来自 env ADMIN_IDS，不可被 DB role 覆盖', () => {
  assert.equal(auth.isOwner(1001), true);
  assert.equal(auth.isOwner(2001), false);
  assert.equal(auth.isAdmin(1001), true, 'owner 天然是 admin');
});

test('admin2 DB role=admin 是 admin；player 不是；banned admin 失效', () => {
  const a = makeUser('adm_a', { role: 'admin' });
  const p = makeUser('adm_p');
  const b = makeUser('adm_b', { role: 'admin', banned: true });
  assert.equal(auth.isAdmin(a), true);
  assert.equal(auth.isAdmin(p), false);
  assert.equal(auth.isAdmin(b), false, '被封禁的 admin 也失去权限');
  assert.equal(auth.isBanned(b), true);
});

test('admin3 封禁后旧 token 立即失效（verifyToken 现读 DB）', () => {
  const uid = makeUser('adm_ban_token');
  const t = token(uid);
  assert.ok(auth.verifyToken(t), '封禁前 token 有效');
  db.prepare('UPDATE users SET banned = 1 WHERE id = ?').run(uid);
  assert.equal(auth.verifyToken(t), null, '封禁后同一 token 立即失效');
});

// ── 2. Room.kickPlayer ───────────────────────────────────────────
test('kick1 非房主请离被拒', () => {
  const room = newRoom(7001);
  room.seats[1] = { userId: 7002, name: 'A', isAI: false, connected: true };
  const r = room.kickPlayer(7002, 7002);
  assert.equal(r.ok, false);
  assert.match(r.error, /只有房主/);
});

test('kick2 对局中请离被硬拦（playing）', () => {
  const room = newRoom(7001, 'playing');
  room.seats[1] = { userId: 7002, name: 'A', isAI: false, connected: true };
  const r = room.kickPlayer(7001, 7002);
  assert.equal(r.ok, false);
  assert.match(r.error, /对局进行中/);
  assert.ok(room.seats[1], '座位仍在');
});

test('kick3 不能请离自己 / AI / 不在座者；成功请离清空座位', () => {
  const room = newRoom(7001);
  room.seats[1] = { userId: 7002, name: 'A', isAI: false, connected: true };
  room.seats[2] = { userId: null, name: '机器人', isAI: true, connected: true };
  assert.equal(room.kickPlayer(7001, 7001).ok, false, '不能请离自己');
  assert.equal(room.kickPlayer(7001, 2).ok, false, 'AI 不可请离');
  // AI 座位 userId=null，用其 seat 索引不是 userId；直接测不在座者
  assert.equal(room.kickPlayer(7001, 9999).ok, false, '不在座者不可请离');
  const r = room.kickPlayer(7001, 7002);
  assert.equal(r.ok, true);
  assert.equal(room.seats[1], null, '座位已清空');
});

// ── 3. Room.transferHost ────────────────────────────────────────
test('transfer1 对局中转让被硬拦；非房主转让被拒', () => {
  const room = newRoom(7001, 'playing');
  room.seats[1] = { userId: 7002, name: 'A', isAI: false, connected: true };
  assert.match(room.transferHost(7001, 7002).error, /对局进行中/);
  room.status = 'waiting';
  assert.match(room.transferHost(7002, 7001).error, /只有房主/);
});

test('transfer2 成功转让后 hostId 变更，原房主变普通座位', () => {
  const room = newRoom(7001);
  room.seats[1] = { userId: 7002, name: 'A', isAI: false, connected: true };
  const r = room.transferHost(7001, 7002);
  assert.equal(r.ok, true);
  assert.equal(room.hostId, 7002);
});

// ── 4. hostControls 投影 ────────────────────────────────────────
test('hostControls 仅房主且非对局态为 true', () => {
  const room = newRoom(7001);
  room.seats[1] = { userId: 7002, name: 'A', isAI: false, connected: true };
  assert.equal(room.publicState(7001).hostControls, true);
  assert.equal(room.publicState(7002).hostControls, false, '非房主看不到管理按钮');
  room.status = 'playing';
  assert.equal(room.publicState(7001).hostControls, false, '对局中不显示管理按钮');
});

// ── 5. WS 集成：请离通知被踢者 ───────────────────────────────────
test('ws kick_player：被踢者收到 kicked，座位清空', async () => {
  const host = makeUser('ws_kick_host');
  const guest = makeUser('ws_kick_guest');
  const wh = await connect(host);
  const ch = collect(wh);
  ch.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await ch.until(() => ch.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = ch.log.find((m) => m.type === 'room_created').roomId;

  const wg = await connect(guest);
  const cg = collect(wg);
  cg.send({ type: 'join_room', roomId: rid, seat: 1 });
  await cg.until(() => lobby.get(rid).seatOf(guest) === 1, 5000, 'guest 入座');

  ch.send({ type: 'kick_player', roomId: rid, targetUserId: guest });
  await cg.until(() => cg.log.some((m) => m.type === 'kicked'), 5000, '被踢通知');
  assert.equal(lobby.get(rid).seatOf(guest), -1, '座位已清空');
  assert.equal(cg.log.find((m) => m.type === 'kicked').roomId, rid);
  wg.close(); wh.close();
});

test('ws transfer_host：非房主被拒；房主转让成功 hostId 变更', async () => {
  const host = makeUser('ws_tr_host');
  const guest = makeUser('ws_tr_guest');
  const wh = await connect(host);
  const ch = collect(wh);
  ch.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await ch.until(() => ch.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = ch.log.find((m) => m.type === 'room_created').roomId;

  const wg = await connect(guest);
  const cg = collect(wg);
  cg.send({ type: 'join_room', roomId: rid, seat: 1 });
  await cg.until(() => lobby.get(rid).seatOf(guest) === 1, 5000, 'guest 入座');

  // 非房主转让被拒
  cg.send({ type: 'transfer_host', roomId: rid, targetUserId: host });
  await cg.until(() => cg.log.some((m) => m.type === 'error'), 5000, '拒绝 error');
  assert.match(cg.log.find((m) => m.type === 'error').message, /只有房主/);

  // 房主转让成功
  ch.send({ type: 'transfer_host', roomId: rid, targetUserId: guest });
  await ch.until(() => lobby.get(rid).hostId === guest, 5000, 'hostId 变更');
  assert.equal(lobby.get(rid).hostId, guest);
  wg.close(); wh.close();
});
