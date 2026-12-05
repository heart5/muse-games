import WebSocket from 'ws';
const BASE = 'http://127.0.0.1:7102';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, o = {}) {
  const r = await fetch(BASE + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) } });
  return r.json().catch(() => ({}));
}
const u = 'id' + Date.now().toString().slice(-7);
const reg = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: u, password: 'pw123456', nickname: '静默测试' }) });
const ws = new WebSocket('ws://127.0.0.1:7102/ws?token=' + encodeURIComponent(reg.token));
const log = [];
ws.on('message', (raw) => log.push(JSON.parse(raw.toString())));
await new Promise((r) => ws.on('open', r));
await sleep(150);
const send = (o) => ws.send(JSON.stringify(o));
send({ type: 'create_room', level: '2', aiTier: 2 });
await sleep(200);
const rid = log.find((m) => m.type === 'room_created').roomId;
send({ type: 'start_game', roomId: rid });
await sleep(300);
const t1 = log.find((m) => m.type === 'turn_timer');
if (!t1) { console.log('FAIL: 无首次 turn_timer'); process.exit(1); }
console.log('1. 首次托管启动, 建议', t1.cards.length, '张');

await sleep(5000);
send({ type: 'select_cards', roomId: rid, cards: [t1.cards[0]] });
await sleep(400);
console.log('2. 点牌后 turn_cancel:', log.some((m) => m.type === 'turn_cancel'));

const mark = log.length;
console.log('3. 静默等待 11 秒…');
await sleep(11000);
const t2 = log.slice(mark).find((m) => m.type === 'turn_timer' && m.deadline > Date.now() - 500);
console.log('4. 10秒静默后重新托管(turn_timer):', !!t2, t2 ? `建议${t2.cards.length}张` : '');

const mark2 = log.length;
await sleep(21500);
const roomMsg = log.slice(mark2).reverse().find((m) => m.room && m.room.lastPlay && m.room.lastPlay.seat === 0);
const played = (roomMsg?.room?.lastPlay?.cards || []).map((c) => c.id);
const same = t2 && t2.action === 'play'
  ? (t2.cards.length === played.length && t2.cards.every((id) => played.includes(id)))
  : !roomMsg;
console.log('5. 重新托管后自动出牌且与建议一致:', same, `(${played.length}张)`);
ws.close();
console.log('测试结束');
process.exit(0);
