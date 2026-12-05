// 托管三修复验证：①建议锁定一致 ②select_cards 取消托管 ③turn_cancel 下发
import WebSocket from 'ws';
const BASE = 'ws://127.0.0.1:7102';
const HTTP = 'http://127.0.0.1:7102';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(p, o = {}) {
  const r = await fetch(HTTP + p, { ...o, headers: { 'Content-Type': 'application/json', ...(o.headers || {}) } });
  return r.json().catch(() => ({}));
}

async function makeUser(tag) {
  const u = tag + Date.now().toString().slice(-7);
  const reg = await api('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: u, password: 'pw123456', nickname: '测试' + tag }) });
  const ws = new WebSocket(BASE + '/ws?token=' + encodeURIComponent(reg.token));
  const log = [];
  ws.on('message', (raw) => log.push(JSON.parse(raw.toString())));
  await new Promise((r) => ws.on('open', r));
  await sleep(150);
  return { ws, log, send: (o) => ws.send(JSON.stringify(o)) };
}

// ── 场景1：一致性（不点牌，等 20 秒托管自动出，比对建议 vs 实际）──
{
  const { ws, log, send } = await makeUser('a');
  send({ type: 'create_room', level: '2', aiTier: 2 });
  await sleep(200);
  const rid = log.find((m) => m.type === 'room_created').roomId;
  send({ type: 'start_game', roomId: rid });
  await sleep(300);
  const tt = log.find((m) => m.type === 'turn_timer');
  if (!tt) console.log('   dbg1:', log.map(m=>m.type).join(','));
  if (tt && tt.action === 'play') {
    console.log('1A. 建议', tt.cards.length, '张，等 21 秒托管出牌…');
    const mark = log.length;
    await sleep(21500);
    // 只找真人（seat 0）自己出的那手——AI 会立刻跟牌，最后一条 lastPlay 是 AI 的
    const mine = log.slice(mark).filter((m) => m.room && m.room.lastPlay && m.room.lastPlay.seat === 0);
    const played = (mine[mine.length-1]?.room?.lastPlay?.cards || []).map((c) => c.id);
    const same = tt.cards.length === played.length && tt.cards.every((id) => played.includes(id));
    console.log('1B. 建议与实际出牌一致:', same, `(${tt.cards.length}张 vs ${played.length}张)`);
  } else {
    console.log('1. 首轮建议 pass/无timer，跳过一致性');
  }
  ws.close();
}

// ── 场景2：点牌取消托管 ──
{
  const { ws, log, send } = await makeUser('b');
  send({ type: 'create_room', level: '2', aiTier: 2 });
  await sleep(200);
  const rid = log.find((m) => m.type === 'room_created').roomId;
  send({ type: 'start_game', roomId: rid });
  await sleep(300);
  const tt = log.find((m) => m.type === 'turn_timer');
  if (!tt) console.log('   dbg2:', log.map(m=>m.type).slice(0,20).join(','));
  if (tt) {
    await sleep(5000);
    send({ type: 'select_cards', roomId: rid, cards: [tt.cards[0]] });
    await sleep(400);
    console.log('2A. select_cards 后收到 turn_cancel:', log.some((m) => m.type === 'turn_cancel'));
    const mk = log.length;
    await sleep(17000);
    console.log('2B. 取消后超期无 auto_played:', !log.slice(mk).some((m) => m.type === 'auto_played'));
  } else {
    console.log('2. 无 turn_timer，跳过');
  }
  ws.close();
}
console.log('测试结束');
process.exit(0);
