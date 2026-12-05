// 验证真人回合 20 秒托管出牌 + turn_timer 消息。
import WebSocket from 'ws';
const BASE = 'http://127.0.0.1:7102';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, o = {}) {
  const r = await fetch(BASE + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) } });
  return r.json().catch(() => ({}));
}
const u = 'tm' + Date.now().toString().slice(-7);
const reg = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: u, password: 'pw123456', nickname: '计时测试' }) });
if (!reg.token) throw new Error('register failed ' + JSON.stringify(reg));
const ws = new WebSocket('ws://127.0.0.1:7102/ws?token=' + encodeURIComponent(reg.token));
const log = [];
ws.on('message', (raw) => log.push(JSON.parse(raw.toString())));
await new Promise((r) => ws.on('open', r));
await sleep(150);
const send = (o) => ws.send(JSON.stringify(o));

send({ type: 'create_room', level: '2', aiTier: 2 });
await sleep(200);
const rid = log.find((m) => m.type === 'room_created').roomId;
console.log('建房', rid);

send({ type: 'start_game', roomId: rid });
await sleep(300);
// start_game 后轮到 seat0（房主本人，真人=FIRST），应收到 turn_timer
const tt = log.find((m) => m.type === 'turn_timer');
console.log('收到 turn_timer:', !!tt, tt ? `action=${tt.action} cards=${tt.cards.length} deadline在${Math.round((tt.deadline-Date.now())/1000)}s后` : '');

// 等 21 秒，看是否自动出牌（action_done / 手牌变化）
const mark = log.length;
console.log('等待 21 秒托管出牌…');
await sleep(21000);
const actions = log.slice(mark).filter((m) => ['action_done', 'auto_played', 'room', 'room_update'].includes(m.type)).map((m) => m.type);
console.log('托管后消息:', [...new Set(actions)].join(','));
const auto = log.find((m) => m.type === 'auto_played');
console.log('auto_played:', auto ? `seat=${auto.seat} action=${auto.action}` : '无');

ws.close();
console.log('测试结束');
