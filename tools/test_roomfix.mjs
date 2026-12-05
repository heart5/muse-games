// 临时验证脚本：两账号测试「waiting 换座」+「封盘房不可被他人恢复」。
// 用法：先起 PORT=7101 DB_PATH=/tmp/musetest/muse.db node platform/server.js
import WebSocket from 'ws';

const BASE = 'http://127.0.0.1:7101';
const WSURL = 'ws://127.0.0.1:7101/ws';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, opts = {}) {
  const r = await fetch(BASE + path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  return r.json().catch(() => ({}));
}
async function register(username) {
  return api('/api/auth/register', {
    method: 'POST', body: JSON.stringify({ username, password: 'pw123456', nickname: username }),
  });
}

function wsClient(token) {
  const ws = new WebSocket(`${WSURL}?token=${encodeURIComponent(token)}`);
  const log = [];
  ws.on('message', (raw) => log.push(JSON.parse(raw.toString())));
  const ready = new Promise((res) => ws.on('open', res));
  return {
    ws, ready, log,
    send(obj) { ws.send(JSON.stringify(obj)); },
    find(pred, after = 0) { return log.slice(after).find(pred); },
    since(n) { return log.slice(n); },
    len() { return log.length; },
    close() { ws.close(); },
  };
}

const stamp = String(Date.now()).slice(-8);
const A = await register('rfa' + stamp);
const B = await register('rfb' + stamp);
if (!A.token || !B.token) throw new Error('register failed: ' + JSON.stringify({ A, B }));

const a = wsClient(A.token); await a.ready; await sleep(100);
a.send({ type: 'create_room', level: '2', aiTier: 4 });
await sleep(150);
const created = a.find((m) => m.type === 'room_created');
const rid = created.roomId;
console.log('A 建房:', rid);

const b = wsClient(B.token); await b.ready; await sleep(100);
b.send({ type: 'join_room', roomId: rid });
await sleep(200);
const bJoin = b.find((m) => m.room && m.room.mySeat >= 0);
console.log('B 加入后消息:', b.log.map((m) => m.type).join(','));
if (!bJoin) throw new Error('B 没收到带座位的房间状态');
console.log('B 默认座位:', bJoin.room.mySeat, '(1=下手，符合复现)');

const mark = b.len();
b.send({ type: 'join_room', roomId: rid, seat: 2 });
await sleep(250);
const bSwap = b.find((m) => m.type === 'room' && m.room && m.room.mySeat === 2, mark);
console.log('B 选座到 2 位:', bSwap ? bSwap.room.mySeat : '失败(未换座)');
const errs = b.since(mark).filter((m) => m.type === 'error').map((m) => m.message);
if (errs.length) console.log('换座错误:', errs);

// A 开局再封盘 → 陌生人 C 不能恢复
const aMark = a.len();
a.send({ type: 'start_game', roomId: rid });
await sleep(200);
a.send({ type: 'suspend_room', roomId: rid });
await sleep(200);
const C = await register('rfc' + stamp);
const c = wsClient(C.token); await c.ready; await sleep(100);
c.send({ type: 'resume_room', roomId: rid });
await sleep(200);
const cErr = c.find((m) => m.type === 'error');
console.log('陌生人 C 恢复 A 的封盘房:', cErr ? cErr.message : '错误地成功');
const aSusp = a.find((m) => m.type === 'suspended', aMark);
console.log('A 收到封盘通知:', !!aSusp);
c.close();

a.close(); b.close();
console.log('测试结束');
