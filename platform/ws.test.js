// WebSocket 入口保护集成测试：消息大小上限 + 每用户频率上限。
// 起临时 HTTP server + attachWebSocket，用真实 ws 客户端验证：
//   1) 正常 ping → pong
//   2) 超大消息 → close 1009
//   3) 超频消息 → close 1008
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { WebSocket } from 'ws';
import jwt from 'jsonwebtoken';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'test-secret-for-ws-middleware-0123456789abcdef';
process.env.WS_MAX_MSG_BYTES = '16384';
process.env.WS_MAX_MSG_PER_SEC = '30';

const auth = await import('./auth.js');
const db = (await import('./db.js')).default;
const { attachWebSocket } = await import('./ws.js');

const server = http.createServer();
const wss = attachWebSocket(server);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

function makeUser(name) {
  const info = db.prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?,?,?)').run(name, 'x', name);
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
function onceMessage(ws, timeout = 2000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('等待消息超时')), timeout);
    ws.once('message', (raw) => { clearTimeout(t); resolve(JSON.parse(raw.toString())); });
  });
}
function onceClose(ws, timeout = 3000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('等待关闭超时')), timeout);
    ws.once('close', (code) => { clearTimeout(t); resolve(code); });
  });
}

test('WS 正常 ping → pong', async () => {
  const ws = await connect(makeUser('u_normal'));
  const p = onceMessage(ws);
  ws.send(JSON.stringify({ type: 'ping' }));
  const msg = await p;
  assert.equal(msg.type, 'pong');
  ws.close();
});

test('WS 超大消息 → close 1009', async () => {
  const ws = await connect(makeUser('u_big'));
  const closed = onceClose(ws);
  ws.send('x'.repeat(20000)); // >16KB
  const code = await closed;
  assert.equal(code, 1009);
});

test('WS 超频消息 → close 1008', async () => {
  const ws = await connect(makeUser('u_flood'));
  const closed = onceClose(ws);
  // 连发 31 条（阈值 30/s），第 31 条应触发限流关闭
  for (let i = 0; i < 31; i++) ws.send(JSON.stringify({ type: 'ping' }));
  const code = await closed;
  assert.equal(code, 1008);
});

test.after(() => {
  try { wss.close(); } catch {}
  try { server.close(); } catch {}
  try { db.close(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
