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
const { attachWebSocket, getRoomWatchers, lobby, emoteAllowed } = await import('./ws.js');
const { unpackDecisionContext } = await import('../games/guandan/decision_context.js');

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
  c.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v3' });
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

test('真人直接出牌 → capture 的建议快照非空（cancel 前取值，修采样缺失）', async () => {
  const { ws, c, rid, room, sug } = await startToMyTurn(makeUser('u_sugcap_ok'), 20261210);
  const hand = new Map((room.myHand || []).map((card) => [card.id, card]));
  const cards = sug.cards.map((id) => hand.get(id)).filter(Boolean);
  assert.equal(cards.length, sug.cards.length, '建议牌应都在自己手牌里');
  // 不先发 select_cards（那会经 turnTouch 清掉 turnSuggestion），直接出牌：
  // 这在修复前会因 cancelTurnTimer 先清而让 capture 拿到 null suggestion。
  const seqBefore = lobby.get(rid).game.history.length;
  c.send({ type: 'play_cards', roomId: rid, cards, seq: 201 });
  await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 201), 5000, 'play ack');
  const roomAfter = lobby.get(rid);
  const packed = roomAfter && roomAfter._decisionContexts && roomAfter._decisionContexts[seqBefore];
  assert.ok(packed, '应落下该 seq 的决策快照');
  const ctx = unpackDecisionContext(packed);
  assert.equal(ctx.isHuman, true);
  assert.ok(ctx.suggestion && ctx.suggestion.cardIds.length > 0,
    `真人直接出牌的 suggestion 不应为 null（实际=${JSON.stringify(ctx.suggestion)}）`);
  assert.deepEqual(ctx.suggestion.cardIds, sug.cards, '落库建议应等于当回合下发给真人的牌');
  ws.close();
});

test('真人点牌接管后再出牌 → suggestion 为 null（语义正确，不变量不碰）', async () => {
  const { ws, c, rid, room, sug } = await startToMyTurn(makeUser('u_sugcap_touch'), 20261210);
  const hand = new Map((room.myHand || []).map((card) => [card.id, card]));
  const cards = sug.cards.map((id) => hand.get(id)).filter(Boolean);
  // 先点牌（turnTouch 清掉 turnSuggestion，玩家已手动接管）
  c.send({ type: 'select_cards', roomId: rid, cards: [cards[0]] });
  await sleep(50);
  const seqBefore = lobby.get(rid).game.history.length;
  c.send({ type: 'play_cards', roomId: rid, cards, seq: 202 });
  await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 202), 5000, 'play ack');
  const packed = lobby.get(rid)?._decisionContexts?.[seqBefore];
  assert.ok(packed, '应落下该 seq 的决策快照');
  assert.equal(unpackDecisionContext(packed).suggestion, null,
    '点牌接管的真人出牌无建议，符合语义');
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

// ── 房间参观：只读实况，绝不亮手牌 ────────────────────────────
// 玩家用 startToMyTurn 开局到真人回合；观察者另开 ws，
// 连接后先收 hello + rooms 两条消息，collect 会全部收下。
async function connectWatcher(uid) {
  const ws = await connect(uid);
  const c = collect(ws);
  await c.until(() => c.log.some((m) => m.type === 'rooms'), 2000, '初始 rooms');
  return { ws, c };
}

test('WS 参观：旁观者见 playing 实况且 mySeat=-1/myHand=null，座位玩家见自己的手牌', async () => {
  const { ws: pws, c: pc, rid } = await startToMyTurn(makeUser('u_watch_player'), 20261213);
  const watcherUid = makeUser('u_watch_viewer');
  // 先建连接再 collect，避免初始 hello/rooms 在 connect 与 collect 之间丢失。
  const ows = await connect(watcherUid);
  const oc = collect(ows);

  oc.send({ type: 'watch_room', roomId: rid });
  await oc.until(() => oc.log.some((m) => m.type === 'watch_joined'), 3000, 'watch_joined');
  await oc.until(() => oc.log.some((m) => m.type === 'room' && m.room && m.room.id === rid), 3000, '参观首帧状态');

  const viewerRoom = [...oc.log].reverse().find((m) => m.type === 'room' && m.room && m.room.id === rid).room;
  assert.equal(viewerRoom.status, 'playing');
  assert.equal(viewerRoom.mySeat, -1, '旁观者 mySeat 应为 -1');
  assert.equal(viewerRoom.myHand, null, '旁观者不得收到任何手牌');
  for (const s of viewerRoom.seats) {
    // 公开状态只可能有牌数，不应出现牌对象
    assert.ok(!('cards' in s) && !('hand' in s), '座位公开状态不应带手牌');
  }

  // 座位玩家自己的视图：mySeat>=0 且 myHand 非空
  const mine = [...pc.log].reverse().find((m) => m.room && m.room.myHand && m.room.id === rid);
  assert.ok(mine, '座位玩家应收到带自己手牌的状态');
  assert.ok(mine.room.mySeat >= 0, '座位玩家 mySeat 应 >=0');
  assert.ok(mine.room.myHand.length > 0, '座位玩家 myHand 非空');

  // 参观者确实登记在册
  assert.ok(getRoomWatchers().get(rid)?.has(watcherUid), '参观集合应含旁观者');
  ows.close();
  pws.close();
});

test('WS 首帧 rooms 列表即带 watchable（新连浏览器不用等操作广播）', async () => {
  const { ws: pws, rid } = await startToMyTurn(makeUser('u_wfirst_p'), 20261216);
  // 新用户连接：服务端在 onopen 立刻发 hello + rooms，这一帧必须已带 watchable。
  // 用 Promise 在 connect 之前就挂好监听，避免 connect→collect 之间丢首帧。
  const ouid = makeUser('u_wfirst_o');
  const firstP = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('首帧 rooms 超时')), 3000);
    const probe = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token(ouid)}`);
    probe.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      // 首帧是 hello，第二帧才是 rooms；必须持续监听，不能用 once。
      if (m.type === 'rooms') { clearTimeout(t); probe.close(); resolve(m); }
    });
    probe.once('error', (e) => { clearTimeout(t); reject(e); });
  });
  const first = await firstP;
  const target = first.rooms.find((r) => r.id === rid);
  assert.ok(target, '首帧列表应包含进行中的房间');
  assert.equal(target.watchable, true, '首帧列表的进行中房间必须标 watchable=true');
  assert.equal(target.mine, false, '旁观者视角 mine=false');
  wsSafeClose(pws);
});

test('WS 参观者发 play_cards / pass / analysis 被拒（不在桌上）', async () => {
  const { ws: pws, rid } = await startToMyTurn(makeUser('u_watch_deny_player'), 20261213);
  const ows = await connect(makeUser('u_watch_deny_obs'));
  const oc = collect(ows);
  oc.send({ type: 'watch_room', roomId: rid });
  await oc.until(() => oc.log.some((m) => m.type === 'watch_joined'), 3000, 'watch_joined');

  // 发三类动作，都应被「你不在桌上」拒绝（不要求 action_ack）
  oc.send({ type: 'play_cards', roomId: rid, cards: [{ id: 'no-such-card' }] });
  oc.send({ type: 'pass', roomId: rid });
  oc.send({ type: 'analysis', roomId: rid });
  await oc.until(() => oc.log.filter((m) => m.type === 'error' && m.message.includes('不在桌上')).length >= 3,
    3000, '三条不在桌上的拒绝');
  const errs = oc.log.filter((m) => m.type === 'error' && m.message.includes('不在桌上'));
  assert.ok(errs.length >= 3, 'play_cards / pass / analysis 都应拒绝参观者');
  // 确保没有任何 analysis 结果泄露
  assert.equal(oc.log.filter((m) => m.type === 'analysis').length, 0, '参观者不应收到算牌建议');
  wsSafeClose(ows);
  wsSafeClose(pws);
});

// 统一的安全关闭：测试里变量命名可能重叠，用函数收口避免误关。
function wsSafeClose(s) { try { s?.close(); } catch {} }

test('WS unwatch_room 后不再收到房间广播', async () => {
  const { ws: pws, c: pc, rid, room, sug } = await startToMyTurn(makeUser('u_unwatch_p'), 20261214);
  const ows = await connect(makeUser('u_unwatch_o'));
  const oc = collect(ows);
  oc.send({ type: 'watch_room', roomId: rid });
  await oc.until(() => oc.log.some((m) => m.type === 'watch_joined'), 3000, 'watch_joined');

  // 取消参观
  oc.send({ type: 'unwatch_room', roomId: rid });
  await oc.until(() => oc.log.some((m) => m.type === 'watch_left'), 3000, 'watch_left');
  const before = oc.log.filter((m) => m.room).length;

  // 座位玩家出牌触发一次 broadcast
  const hand = new Map((room.myHand || []).map((card) => [card.id, card]));
  const cards = sug.cards.map((id) => hand.get(id)).filter(Boolean);
  pc.send({ type: 'play_cards', roomId: rid, cards });
  await pc.until(() => pc.log.some((m) => m.type === 'action_done' || m.type === 'game_finished'), 5000, '出牌广播');
  // 给旁观者一点时间（若仍在订阅会收到 room 消息）
  await sleep(300);
  const after = oc.log.filter((m) => m.room).length;
  assert.equal(after, before, '取消参观后不应再收到房间广播');
  wsSafeClose(ows);
  wsSafeClose(pws);
});

test('WS watch_room 拒绝在座玩家和不存在的房间', async () => {
  const playerUid = makeUser('u_wreject_p');
  const { ws: pws, c: pc, rid } = await startToMyTurn(playerUid, 20261215);

  // 座位玩家本人不能参观自己的房间：服务端直接回 error，且不进参观集合。
  pc.send({ type: 'watch_room', roomId: rid });
  await pc.until(() => pc.log.some((m) => m.type === 'error' && m.message.includes('已在牌桌')), 3000, '在座拒绝');
  const watchers = getRoomWatchers();
  assert.ok(!watchers.has(rid) || !watchers.get(rid).has(playerUid), '在座玩家不应出现在参观集合');

  // 不存在的房间：新用户连接后发 watch_room 应收到 error
  const ouid = makeUser('u_wreject_o');
  const ows = await connect(ouid);
  const oc = collect(ows);
  oc.send({ type: 'watch_room', roomId: 'no-such-room' });
  await oc.until(() => oc.log.some((m) => m.type === 'error'), 3000, '不成立房间的 error');
  const err = oc.log.find((m) => m.type === 'error');
  assert.ok(err.message.includes('房间不存在'), '不存在的房间应明确拒绝');
  wsSafeClose(ows);
  wsSafeClose(pws);
});

test('WS get_engines 返回 v3/v2 两引擎（v1 已退役）', async () => {
  const ws = await connect(makeUser('u_engines'));
  const p = onceMessage(ws);
  ws.send(JSON.stringify({ type: 'get_engines' }));
  const msg = await p;
  assert.equal(msg.type, 'engines', '应返回 engines 消息');
  assert.ok(Array.isArray(msg.engines), 'engines 应是数组');
  const ids = msg.engines.map((e) => e.id);
  assert.ok(!ids.includes('v1'), '不应含已退役的 v1');
  assert.ok(ids.includes('v2'), '应含 v2（唯一兜底）');
  assert.ok(ids.includes('v3'), '应含 v3（guandan-rl 潜渊）');
  ws.close();
});

test('WS create_room aiEngine=v3/v2 → 房间 aiEngine 生效；非法 id 回退默认 v3', async () => {
  const uid = makeUser('u_eng_sel');
  const ws = await connect(uid);
  const c = collect(ws);

  // 合法 v3：房间应落到 v3
  c.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v3' });
  await c.until(() => c.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = c.log.find((m) => m.type === 'room_created').roomId;
  const room = lobby.get(rid);
  assert.equal(room.engine, 'v3', '合法 v3 应生效');
  assert.equal(room.publicState(uid).aiEngine, 'v3', 'publicState 应暴露 v3');

  // 非法 id（含已退役 v1）：应回退默认 v3，不抛错
  c.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'not-an-engine' });
  await c.until(() => c.log.filter((m) => m.type === 'room_created').length >= 2, 5000, '第二间房');
  const rid2 = c.log.filter((m) => m.type === 'room_created')[1].roomId;
  const room2 = lobby.get(rid2);
  assert.equal(room2.engine, 'v3', '非法引擎 id 应回退默认 v3');

  // 已退役的 v1 也应按「未知 id」安全回退默认 v3，不抛错
  c.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await c.until(() => c.log.filter((m) => m.type === 'room_created').length >= 3, 5000, '第三间房');
  const rid3 = c.log.filter((m) => m.type === 'room_created')[2].roomId;
  assert.equal(lobby.get(rid3).engine, 'v3', '退役的 v1 应安全回退默认 v3');

  wsSafeClose(ws);
});

// 3C-1c：轻表情限流纯判定
test('emoteAllowed：非法 code 返回 invalid', () => {
  assert.equal(emoteAllowed(null, 'not-in-whitelist', 1, 1000), 'invalid');
  assert.equal(emoteAllowed(null, 'cheers', 1, 1000), 'ok');
});

test('emoteAllowed：同表情 3s 内冷却', () => {
  const st = { code: 'cheers', lastTs: 1000, count: 1, matchId: 1 };
  assert.equal(emoteAllowed(st, 'cheers', 1, 1000 + 2999), 'cooldown');
  assert.equal(emoteAllowed(st, 'cheers', 1, 1000 + 3000), 'ok');
  assert.equal(emoteAllowed(st, 'like', 1, 1000 + 100), 'ok');   // 换表情不冷却
});

test('emoteAllowed：每局 10 条上限，换局重置', () => {
  const st = { code: 'cheers', lastTs: 0, count: 10, matchId: 1 };
  assert.equal(emoteAllowed(st, 'like', 1, 5000), 'limit');     // 同局到顶
  assert.equal(emoteAllowed(st, 'like', 2, 5000), 'ok');        // 换局重置
});

test.after(() => {
  try { wss.close(); } catch {}
  try { server.close(); } catch {}
  try { db.close(); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
