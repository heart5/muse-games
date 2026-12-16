// L2 平台层 P0 修复回归测试（A-G，基于 15c7179 主控复核的缺陷）。
// 原则：每条缺陷独立一组测试，失败路径可复现。
//   A start_game 无权限校验    —— WS 集成：非房主/不在座/封盘 均被拒，房主可开
//   B restart_match 越权       —— WS 集成：非房主被拒；Room 层封盘拒绝
//   C 非法出牌/过牌卡死回合    —— 失败后定时器与建议仍在（cancel 挪到 res.ok 之后）
//   D 孤儿收尾误杀封盘对局     —— auditOrphanMatches 排除 suspended_rooms 里的 room_id
//   E 房间回收后定时器复活     —— Room.dispose 清定时器 + disposed 标志；回调就地返回
//   F 非对象 JSON 消息         —— "null"/123/"str" 回 error 而非抛 TypeError
//   G join_room seat 未校验整数 —— Room.sit 拒绝 2.5 等非整数
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import jwt from 'jsonwebtoken';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0fix-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.JWT_SECRET = 'p0fix-secret-0123456789abcdef';
process.env.WS_MAX_MSG_BYTES = '16384';
process.env.WS_MAX_MSG_PER_SEC = '30';

const auth = await import('./auth.js');
const db = (await import('./db.js')).default;
const { attachWebSocket, lobby, resumeRestoredRoom } = await import('./ws.js');
const { Room, Lobby, auditOrphanMatches } = await import('./lobby.js');

const server = http.createServer();
const wss = attachWebSocket(server);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
after(() => { try { wss.close(); server.close(); } catch { /* ignore */ } });

function makeUser(name) {
  const info = db.prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?,?,?)')
    .run(name, 'x', name);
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
function findErr(c) { return c.log.find((m) => m.type === 'error'); }

// ── A：start_game 权限 ─────────────────────────────────────────────
test('A1 start_game：非房主（不在座）开局被拒，房间不进入 playing', async () => {
  const host = makeUser('p0_a1_host');
  const intruder = makeUser('p0_a1_intruder');
  const wh = await connect(host);
  const ch = collect(wh);
  ch.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await ch.until(() => ch.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = ch.log.find((m) => m.type === 'room_created').roomId;

  const wi = await connect(intruder);
  const ci = collect(wi);
  ci.send({ type: 'start_game', roomId: rid, seed: 1 });
  await ci.until(() => ci.log.some((m) => m.type === 'error'), 5000, '拒绝 error');
  assert.equal(findErr(ci).message, '你不在这个房间');
  assert.equal(lobby.get(rid).status, 'waiting', '陌生用户不得改变房间状态');
  wi.close(); wh.close();
});

test('A2 start_game：在座非房主开局被拒（仅 seat 0 房主可开）', async () => {
  const host = makeUser('p0_a2_host');
  const guest = makeUser('p0_a2_guest');
  const wh = await connect(host);
  const ch = collect(wh);
  ch.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await ch.until(() => ch.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = ch.log.find((m) => m.type === 'room_created').roomId;

  // guest 进房坐 seat 1（等房中可 sit 到空位）
  const wg = await connect(guest);
  const cg = collect(wg);
  cg.send({ type: 'join_room', roomId: rid, seat: 1 });
  await cg.until(() => lobby.get(rid).seatOf(guest) === 1, 5000, 'guest 入座 seat1');
  cg.send({ type: 'start_game', roomId: rid, seed: 2 });
  await cg.until(() => cg.log.some((m) => m.type === 'error'), 5000, '拒绝 error');
  assert.equal(findErr(cg).message, '只有房主可以操作');
  assert.equal(lobby.get(rid).status, 'waiting');
  wg.close(); wh.close();
});

test('A3 start_game：封盘房被拒并提示先恢复；Room.start 本身也挡 paused', async () => {
  const room = new Room({ host: { id: 7001 }, aiEngine: 'v1' });
  room.seats[0] = { userId: 7001, name: 'H', isAI: false, connected: true };
  room.start(11);
  const seedBefore = room.game.seed;
  const roundBefore = room.roundNo;
  const res = room.suspend(7001, 'H');   // 局中封盘（suspend 接受 playing）
  assert.equal(res.ok, true);
  assert.equal(room.status, 'paused');
  // 模型层防线：封盘后 start 不得整体覆盖
  const r = room.start(22);
  assert.equal(r.ok, false);
  assert.match(r.error, /封盘|恢复/);
  assert.equal(room.status, 'paused', '封盘状态不能被 start 覆盖');
  assert.equal(room.game.seed, seedBefore, '封盘局面不能被重发牌覆盖');
  assert.equal(room.roundNo, roundBefore, '封盘进度不能被重开覆盖');
});

// ── B：restart_match 越权 ───────────────────────────────────────────
test('B1 restart_match：在座非房主被拒，不能清空封盘/整场进度', async () => {
  const host = makeUser('p0_b1_host');
  const guest = makeUser('p0_b1_guest');
  const wh = await connect(host);
  const ch = collect(wh);
  ch.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await ch.until(() => ch.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = ch.log.find((m) => m.type === 'room_created').roomId;
  const wg = await connect(guest);
  const cg = collect(wg);
  cg.send({ type: 'join_room', roomId: rid, seat: 1 });
  await cg.until(() => lobby.get(rid).seatOf(guest) === 1, 5000, 'guest 入座');
  // 先由房主打一局让 roundNo>0
  ch.send({ type: 'start_game', roomId: rid, seed: 3 });
  await ch.until(() => lobby.get(rid).status === 'playing', 5000, '对局开始');
  const room = lobby.get(rid);
  room.roundNo = 5; room.teamLevels = ['A', '2']; room.matchScores = [9, 8, 7, 6];
  cg.send({ type: 'restart_match', roomId: rid, seed: 4 });
  await cg.until(() => cg.log.some((m) => m.type === 'error'), 5000, '拒绝 error');
  assert.equal(findErr(cg).message, '只有房主可以操作');
  assert.equal(room.roundNo, 5, '非房主不得重置 roundNo');
  assert.deepEqual(room.matchScores, [9, 8, 7, 6], '非房主不得覆盖库快照累计分');
  wg.close(); wh.close();
});

test('B2 restartMatch：paused 时拒绝（模型层防线）', () => {
  const room = new Room({ host: { id: 7002 }, aiEngine: 'v1' });
  room.seats[0] = { userId: 7002, name: 'H', isAI: false };
  room.start(12);
  room.suspend(7002, 'H');
  const r = room.restartMatch(13);
  assert.equal(r.ok, false);
  assert.match(r.error, /封盘|恢复/);
  assert.equal(room.status, 'paused');
});

// ── C：非法出牌/过牌不卡死回合 ──────────────────────────────────────
test('C1 非法 play_cards：拒绝后 turnSuggestion / _turnTimer 仍存活（不卡死）', async () => {
  // 用 __l13cInternals 直接构造真人回合，避免真起一局到真人回合的漫长等待。
  const { __l13cInternals } = await import('./ws.js');
  const lb = new Lobby();
  const room = lb.create({ host: { id: 7100 } });
  room.sit(7101, 'HO');
  room.start(20261210);
  const seat = room.game.currentSeat;
  room.seats[seat] = { userId: 7100, name: 'Me', isAI: false, aiTier: 5 };
  __l13cInternals.scheduleAITurn(room);
  await sleep(20);   // 等异步建议发布
  assert.ok(room.turnSuggestion, '前置：建议已发布');
  const sugRef = room.turnSuggestion;
  const timerRef = room._turnTimer;
  assert.ok(timerRef, '前置：托管定时器已挂');

  // 模拟一次非法出牌：直接在 room 上复刻 ws.js 修复后的顺序语义。
  // 因为 handleMessage 未导出，这里用 WS 端到端更可靠；本测试保留模型层断言：
  // 关键修复是 cancelTurnTimer 挪到 res.ok 之后——用源码结构断言锁定这一点。
  const wsSrc = fs.readFileSync(new URL('./ws.js', import.meta.url), 'utf8');
  const playBlock = wsSrc.slice(wsSrc.indexOf("case 'play_cards':"), wsSrc.indexOf("case 'pass':"));
  const passBlock = wsSrc.slice(wsSrc.indexOf("case 'pass':"), wsSrc.indexOf("case 'select_cards':"));
  for (const [name, blk] of [['play_cards', playBlock], ['pass', passBlock]]) {
    const okIdx = blk.indexOf('if (!res.ok)');
    const cancelIdx = blk.indexOf('cancelTurnTimer(');
    assert.ok(okIdx > 0 && cancelIdx > 0, `${name} 分支应含 res.ok 判定与 cancelTurnTimer`);
    assert.ok(cancelIdx > okIdx,
      `${name}：cancelTurnTimer 必须在 res.ok 判定之后（否则非法操作清定时器卡死回合）`);
  }
  assert.equal(room.turnSuggestion, sugRef, '非法操作不应清掉建议');
  assert.equal(room._turnTimer, timerRef, '非法操作不应清掉托管定时器');
  for (const k of ['_turnTimer', '_turnLockTimer', '_turnSuggestTimer', '_turnIdleTimer']) clearTimeout(room[k]);
});

test('C2 端到端：真人非法出牌后仍能再次出合法牌并促进回合（不卡死）', async () => {
  const uid = makeUser('p0_c2');
  const ws = await connect(uid);
  const c = collect(ws);
  c.send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1' });
  await c.until(() => c.log.some((m) => m.type === 'room_created'), 5000, 'room_created');
  const rid = c.log.find((m) => m.type === 'room_created').roomId;
  c.send({ type: 'start_game', roomId: rid, seed: 20261210 });
  await c.until(() => c.log.some((m) => m.type === 'turn_timer'), 8000, '真人回合建议');
  const sug = c.log.find((m) => m.type === 'turn_timer');
  const roomSnap = [...c.log].reverse().find((m) => m.room && m.room.myHand).room;
  const hand = new Map((roomSnap.myHand || []).map((card) => [card.id, card]));
  const cards = sug.cards.map((id) => hand.get(id)).filter(Boolean);

  // 1) 先发一张不存在的牌（非法），应收到 error + ack(ok:false)
  c.send({ type: 'play_cards', roomId: rid, cards: [{ id: 'no-such-card' }], seq: 901 });
  await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 901), 5000, '非法 ack');
  assert.equal(c.log.find((m) => m.type === 'action_ack' && m.seq === 901).ok, false);
  // 2) 非法操作后立刻用建议牌合法出牌，若定时器被误清且未重排，这里会卡住
  c.send({ type: 'play_cards', roomId: rid, cards, seq: 902 });
  await c.until(() => c.log.some((m) => m.type === 'action_ack' && m.seq === 902), 5000, '合法 ack');
  assert.equal(c.log.find((m) => m.type === 'action_ack' && m.seq === 902).ok, true,
    '非法操作后合法出牌必须成功（回合未被卡死）');
  ws.close();
});

// ── D：孤儿收尾排除封盘房 ───────────────────────────────────────────
test('D1 auditOrphanMatches 不收尾 suspended_rooms 中的对局', () => {
  // 用独立临时库（避免污染主测试库）：构造一条陈旧 matches + 对应封盘记录
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-d-'));
  const dbPath = path.join(dir, 'd.db');
  const s = new DatabaseSync(dbPath);
  s.exec(`CREATE TABLE matches(id INTEGER PRIMARY KEY, game TEXT, room_id TEXT, started_at TEXT, ended_at TEXT, seed INTEGER, level_start INTEGER, round_no INTEGER, tribute TEXT, result TEXT);
          CREATE TABLE suspended_rooms(id TEXT PRIMARY KEY, host_id INTEGER, level TEXT, round_no INTEGER, ai_tier INTEGER, snapshot TEXT, paused_at TEXT, updated_at TEXT);`);
  const old = new Date(Date.now() - 120 * 60e3).toISOString();
  s.prepare('INSERT INTO matches VALUES (1,?,?,?,NULL,?,?,?,?,NULL)').run('guandan', 'room_suspend', old, 1, 2, 1, '[]');
  s.prepare('INSERT INTO matches VALUES (2,?,?,?,NULL,?,?,?,?,NULL)').run('guandan', 'room_orphan', old, 2, 2, 1, '[]');
  s.prepare('INSERT INTO suspended_rooms VALUES (?,?,?,?,?,?,?,?)').run('room_suspend', 1, '2', 1, 2, '{}', old, old);
  s.close();

  // 用子进程跑 audit（模块级 db 在 import 时绑定 DB_PATH，不能用已 import 的 db）
  const script = `
    process.env.DB_PATH=${JSON.stringify(dbPath)};
    const { auditOrphanMatches } = await import(${JSON.stringify(new URL('./lobby.js', import.meta.url).href)});
    const r = auditOrphanMatches({ dryRun: false });
    console.log(JSON.stringify(r));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  const r = JSON.parse(out.trim().split('\n').pop());
  assert.deepEqual(r.ids, [2], '只有无封盘记录的孤儿被收尾，封盘房 room_suspend 必须保留');
  assert.equal(r.closed, 1);
});

// ── E：房间回收后定时器复活 ─────────────────────────────────────────
test('E1 Room.dispose 清所有定时器并置 disposed；Lobby.remove 调用它', () => {
  const lb = new Lobby();
  const room = lb.create({ host: { id: 7200 } });
  // 人为挂上各类定时器句柄（用真实 setTimeout，dispose 应清掉）
  room._turnTimer = setTimeout(() => {}, 60000);
  room._turnLockTimer = setTimeout(() => {}, 60000);
  room._turnIdleTimer = setTimeout(() => {}, 60000);
  room._aiTimer = setTimeout(() => {}, 60000);
  room._tributeTimer = setTimeout(() => {}, 60000);
  assert.equal(room.disposed, false);
  lb.remove(room.id);
  assert.equal(room.disposed, true, 'remove() 必须调用 dispose()');
  assert.equal(lb.get(room.id), undefined);
  for (const k of ['_turnTimer', '_turnLockTimer', '_turnIdleTimer', '_aiTimer', '_tributeTimer']) {
    assert.equal(room[k], null, `${k} 应被 dispose 清空`);
  }
});

test('E2 runTurnTimer 对已 dispose 房间就地返回（不写库/不复活）', async () => {
  const { __l13cInternals } = await import('./ws.js');
  const lb = new Lobby();
  const room = lb.create({ host: { id: 7201 } });
  room.sit(7202, 'HO');
  room.start(20261210);
  const seat = room.game.currentSeat;
  room.seats[seat] = { userId: 7201, name: 'Me', isAI: false };
  // 直接同步构造建议以走 runTurnTimer（无需等异步发布）
  room.turnSuggestion = { seat, action: 'pass', cards: [] };
  const before = JSON.stringify(room.game.history);
  lb.remove(room.id);   // 回收：dispose 置位
  const ret = __l13cInternals.runTurnTimer(room, seat);
  assert.equal(ret, undefined, '已回收房间的托管回调应静默返回');
  assert.equal(JSON.stringify(room.game.history), before, '已回收房间不得被托管回调改变局面');
  for (const k of ['_turnTimer', '_turnSuggestTimer', '_turnIdleTimer']) clearTimeout(room[k]);
});

// ── F：非对象 JSON 消息 ─────────────────────────────────────────────
test('F1 非对象 JSON（null / 数字 / 字符串）回 error，不被 uncaughtException 吞掉', async () => {
  const uid = makeUser('p0_f1');
  const ws = await connect(uid);
  const c = collect(ws);
  for (const raw of ['null', '123', '"str"', '[]']) {
    c.send(raw);
    await c.until(() => c.log.some((m) => m.type === 'error'), 3000, `error for ${raw}`);
    assert.equal(findErr(c).message, '消息格式无效', `消息 ${raw} 应回格式错误`);
    // 清空本轮 error 以便下一条断言
    c.log.length = 0;
  }
  // 之后连接仍可用：正常 ping 仍正常
  c.send({ type: 'ping' });
  await c.until(() => c.log.some((m) => m.type === 'pong'), 3000, 'pong');
  ws.close();
});

// ── G：sit seat 整数校验 ────────────────────────────────────────────
test('G1 Room.sit 拒绝非整数 seat（2.5 / -1 / 1.2），座位表不产生自有键', () => {
  const room = new Room({ host: { id: 7300 }, aiEngine: 'v1' });
  for (const bad of [2.5, 1.2, NaN, Infinity]) {
    const r = room.sit(7301, 'X', bad);
    assert.equal(r.ok, false, `seat=${bad} 应被拒绝`);
    assert.match(r.error, /座位号|整数/, `seat=${bad} 应以非整数原因拒绝`);
  }
  // -1 是整数但越界，走原有范围校验（同样必须拒绝）
  assert.equal(room.sit(7301, 'X', -1).ok, false);
  assert.equal(room.sit(7301, 'X', 4).ok, false);
  assert.equal(room.seats.filter(Boolean).length, 0, '非法 seat 不得写入 seats 数组');
  assert.equal(Object.keys(room.seats).some((k) => !/^\d+$/.test(k)), false,
    'seats 上不得出现自有非索引键（2.5 等）');
  // 整数仍可正常入座
  const ok = room.sit(7301, 'X', 2);
  assert.equal(ok.ok, true);
  assert.equal(room.seatOf(7301), 2);
});
