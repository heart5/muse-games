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

// ── C：play_cards / pass 的 action_ack 单播回执 ──────────────
// 沿用本文件「临时 DB + 真实 ws 客户端 + attachWebSocket」的起服务方式。
// 驱动一局到真人回合（房主 seat0），用 turnSuggestion 选牌/不要，验证 ack。
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
    send: (o) => ws.send(JSON.stringify(o)),
    // 等待某个断言成立；服务端其余广播（room/action_done）不干扰。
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

// 建房 → 开局 → 等到真人回合的 turn_timer（带建议牌 id）→ 返回 { c, rid, room, sug }
// 注意：开局广播 game_started 时 turnSuggestion 尚未生成（scheduleAI 在其后），
// 建议牌随 turn_timer 单独下发，行情快照取 game_started 的 room。
async function startToMyTurn(uid, seed) {
  const ws = await connect(uid);
  const c = collect(ws);
  c.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await c.until(() => c.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = c.log.find((m) => m.type === 'room_created').roomId;
  c.send({ type: 'start_game', roomId: rid, seed });
  await c.until(() => c.log.some((m) => m.type === 'turn_timer'), 8000, '真人回合建议');
  const room = [...c.log].reverse().find((m) => m.room && m.room.myHand).room;
  const sug = c.log.find((m) => m.type === 'turn_timer');
  return { ws, c, rid, room, sug };
}

test('WS play_cards / pass 成功 → action_ack(ok:true) 单播', async () => {
  const { ws, c, rid, room, sug } = await startToMyTurn(makeUser('u_ack_ok'), 20261210);
  // 出牌：用 turn_timer 建议的 id 映射回完整牌对象（play() 只认 id）
  const hand = new Map((room.myHand || []).map((card) => [card.id, card]));
  const cards = sug.cards.map((id) => hand.get(id)).filter(Boolean);
  assert.equal(cards.length, sug.cards.length, '建议牌应都在自己手牌里');
  c.send({ type: 'play_cards', roomId: rid, cards, seq: 101 });
  await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 101), 5000, 'play ack');
  const playAck = c.log.find((m) => m.type === 'action_ack' && m.seq === 101);
  assert.equal(playAck.action, 'play');
  assert.equal(playAck.ok, true);

  // 等下一次轮到自己再发 pass（AI 会推进若干手）；用 join_room 主动取快照
  await sleep(300);
  let passed = false;
  for (let i = 0; i < 60 && !passed; i++) {
    c.send({ type: 'join_room', roomId: rid });
    await sleep(80);
    const r = [...c.log].reverse().find((m) => m.room && m.room.myHand);
    if (r && r.room.currentSeat === r.room.mySeat && r.room.phase === 'playing') {
      c.send({ type: 'pass', roomId: rid, seq: 102 });
      await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 102), 3000, 'pass ack');
      const passAck = c.log.find((m) => m.type === 'action_ack' && m.seq === 102);
      assert.equal(passAck.action, 'pass');
      assert.equal(passAck.ok, true);
      passed = true;
    }
  }
  assert.equal(passed, true, '应能在后续回合成功 pass');
  ws.close();
});

test('WS 非法牌 → error 与 action_ack(ok:false) 文案一致', async () => {
  const { ws, c, rid } = await startToMyTurn(makeUser('u_ack_bad'), 20261211);
  // 明显非法：不存在的牌 id
  c.send({ type: 'play_cards', roomId: rid, cards: [{ id: 'no-such-card' }], seq: 201 });
  await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 201), 5000, 'reject ack');
  await c.until(() => c.log.some((m) => m.type === 'error'), 5000, 'reject error');
  const ack = c.log.find((m) => m.type === 'action_ack' && m.seq === 201);
  const err = c.log.find((m) => m.type === 'error');
  assert.equal(ack.action, 'play');
  assert.equal(ack.ok, false);
  assert.ok(ack.error, '拒绝回执应带 error 文案');
  // 提示唯一来源 = case 'error'：两者文案必须一致，前端才能只 toast 一次。
  assert.equal(ack.error, err.message, 'ack.error 应与 error.message 一致');
  ws.close();
});

test('WS pass 拒绝路径（无房间）也发 error + action_ack(ok:false)', async () => {
  const ws = await connect(makeUser('u_ack_passrej'));
  const c = collect(ws);
  c.send({ type: 'pass', roomId: 'no-such-room', seq: 301 });
  await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 301), 5000, 'pass reject ack');
  await c.until(() => c.log.some((m) => m.type === 'error'), 5000, 'pass reject error');
  const ack = c.log.find((m) => m.type === 'action_ack' && m.seq === 301);
  const err = c.log.find((m) => m.type === 'error');
  assert.equal(ack.action, 'pass');
  assert.equal(ack.ok, false);
  assert.equal(ack.error, '房间不存在或牌局未开始');
  assert.equal(err.message, ack.error, 'pass 拒绝的 error 文案应与 ack 一致');
  ws.close();
});

test('WS 无 seq 的 play_cards 不回 ack（兼容老客户端）', async () => {
  const { ws, c, rid } = await startToMyTurn(makeUser('u_ack_noseq'), 20261212);
  const before = c.log.filter((m) => m.type === 'action_ack').length;
  c.send({ type: 'play_cards', roomId: rid, cards: [{ id: 'no-such-card' }] });
  await sleep(200);
  assert.equal(c.log.filter((m) => m.type === 'action_ack').length, before, '无 seq 不应产生 ack');
  ws.close();
});

test.after(() => {
  try { wss.close(); } catch {}
  try { server.close(); } catch {}
  try { db.close(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
