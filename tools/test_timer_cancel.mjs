// 验证玩家手动出牌后，20 秒托管被取消（不会重复出牌）。
import WebSocket from 'ws';
const BASE = 'http://127.0.0.1:7102';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, o = {}) {
  const r = await fetch(BASE + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) } });
  return r.json().catch(() => ({}));
}
const u = 'tc' + Date.now().toString().slice(-7);
const reg = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: u, password: 'pw123456', nickname: '取消测试' }) });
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

const tt = log.find((m) => m.type === 'turn_timer');
const roomMsg = log.filter((m) => m.room && m.room.myHand).pop();
const myHand = roomMsg.room.myHand;
// 用建议 id 从自己手牌取完整牌对象，手动出牌
const cards = tt.cards.map((id) => myHand.find((c) => c.id === id)).filter(Boolean);
console.log('手动出建议牌', cards.length, '张');
send({ type: 'play_cards', roomId: rid, cards });
await sleep(400);
const errs = log.filter((m) => m.type === 'error');
console.log('出牌错误:', errs.map((e) => e.message).join(',') || '无');
console.log('手动出牌后 auto_played 数:', log.filter((m) => m.type === 'auto_played').length, '(应 0)');

const mark = log.length;
await sleep(20500);
const autos = log.slice(mark).filter((m) => m.type === 'auto_played');
console.log('再等21秒后新增 auto_played:', autos.length, '(应 0，取消生效)');

ws.close();
console.log('测试结束');
