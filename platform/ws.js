// WebSocket 实时对战
import { WebSocketServer } from 'ws';
import { verifyToken } from './auth.js';
import { Lobby, DEFAULT_ROOM_STYLE, sanitizeEngineId } from './lobby.js';
import { avatarChar } from './account.js';
import { play, PHASE, submitTribute, aiTributeCard, decideWith, decideWithAxes, getEngine, listEngines, normalizeStyle, identify } from '../games/guandan/index.js';
import { scoreDeltas } from '../games/guandan/scoring.js';
import { settleJiuling } from './economy.js';
// Phase 1 块3：可出牌型枚举的权威口径（P-1 锁定文件，只 import 调用不改）。
import { enumeratePlays } from '../games/guandan/foundation/enumeration.js';
import { captureSuggestion, captureHumanAction, cancelCapture } from './style_capture.js';
import { snapshotDecisionContext, packDecisionContext } from '../games/guandan/decision_context.js';
import { performance } from 'node:perf_hooks';
import db from './db.js';
import { recordActivity } from './activity.js';

const lobby = new Lobby();
// userId -> Set(ws)
const userSockets = new Map();
// roomId -> Set(userId)：只读参观者，不在座位上、只收 publicState 投影。
// 导出仅供测试读取同一份引用；生产逻辑不要从外部改它。
const roomWatchers = new Map();
export function getRoomWatchers() { return roomWatchers; }

// 管理员封禁时断开该用户所有在线连接（含 WS 牌桌），让封禁立即生效。
export function kickUserSockets(userId) {
  const set = userSockets.get(Number(userId));
  if (!set) return;
  for (const ws of set) {
    try { send(ws, { type: 'banned', message: '账号已被封禁' }); } catch { /* ignore */ }
    try { ws.close(1008, 'banned'); } catch { /* ignore */ }
  }
}
// 供 admin.js 调用（避免循环 import：admin.js 只依赖 ws.js 的具名导出）。
globalThis.__kickUserSockets = kickUserSockets;

// ── WS 入口保护：消息大小 + 频率上限（防恶意客户端打爆 event loop）──
// 阈值经 env 可配，便于线上调优。正常掼蛋消息 <2KB、每秒按不了 30 次，不会误伤。
// 注：这里的 Date.now() 只用于限流窗口，不参与任何 AI 决策分支——铁律 12（决策路径禁读墙上时钟）不适用。
const WS_MAX_MSG_BYTES = Number(process.env.WS_MAX_MSG_BYTES || 16384);   // 16KB
const WS_MAX_MSG_PER_SEC = Number(process.env.WS_MAX_MSG_PER_SEC || 30);  // 每用户每秒 30 条
// userId -> { start, count }，固定 1 秒窗口
const msgRate = new Map();

export function attachWebSocket(server) {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const token = url.searchParams.get('token');
    const payload = token ? verifyToken(token) : null;
    if (!payload) {
      ws.send(JSON.stringify({ type: 'error', message: '认证失败' }));
      ws.close();
      return;
    }

    const userId = payload.uid;
    const user = db.prepare('SELECT id, username, nickname FROM users WHERE id = ?').get(userId);
    if (!user) {
      ws.send(JSON.stringify({ type: 'error', message: '用户不存在' }));
      ws.close();
      return;
    }
    ws.userId = userId;
    ws.user = user;

    if (!userSockets.has(userId)) userSockets.set(userId, new Set());
    userSockets.get(userId).add(ws);

    send(ws, { type: 'hello', user: { id: user.id, username: user.username, nickname: user.nickname } });
    // 「我是否参与」是每人不同的视图，连上时也必须带 userId，
    // 否则首屏把自己的封盘房显示成「已封盘」按钮（进不去的样子）。
    send(ws, { type: 'rooms', rooms: decorateRooms(userId) });

    ws.on('message', (raw) => {
      // 1) 单条大小上限：超大包直接关连接（1009 = message too big）
      if (raw.length > WS_MAX_MSG_BYTES) {
        console.warn(`[ws] 用户 ${userId} 消息过大 ${raw.length}B，关闭连接`);
        ws.close(1009, 'message too big');
        return;
      }
      // 2) 每用户频率上限：固定 1 秒窗口，超限关闭（1008 = policy violation）
      const now = Date.now();
      let rate = msgRate.get(userId);
      if (!rate || now - rate.start >= 1000) {
        rate = { start: now, count: 0 };
        msgRate.set(userId, rate);
      }
      if (++rate.count > WS_MAX_MSG_PER_SEC) {
        console.warn(`[ws] 用户 ${userId} 消息超频 ${rate.count}/s，关闭连接`);
        ws.close(1008, 'rate limit');
        return;
      }
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      handleMessage(ws, msg);
    });

    ws.on('close', () => {
      const set = userSockets.get(userId);
      let lastGone = false;
      if (set) {
        set.delete(ws);
        // 一个用户可开多个标签页：只有最后一条连接断开才取消参观订阅，
        // 否则关掉一个标签页会把另一个标签页的参观一起弄丢。
        if (set.size === 0) {
          userSockets.delete(userId);
          removeUserFromAllWatchers(userId);
          lastGone = true;
        }
      }
      // 3B-B3 断线感知：该用户最后一条连接断开时，把其所在房间的座位标为离线并广播。
      // 只改展示态 connected，不改房间状态、不停定时器（托管仍可打完，避免僵尸封盘房）。
      if (lastGone) {
        for (const room of lobby.rooms.values()) {
          const seat = room.seatOf(userId);
          if (seat < 0) continue;
          if (room.seats[seat]) room.seats[seat].connected = false;
          broadcast(room, { type: 'room_update' });
        }
      }
    });

    // 心跳
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
  });

  // 25 秒心跳（绕开 Cloudflare 100 秒超时）
  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws.isAlive === false) return ws.terminate();
      ws.isAlive = false;
      ws.ping();
    });
    // 顺带清理过期的限流窗口条目（每用户一条，防止长期运行 Map 膨胀）
    const cutoff = Date.now() - 1000;
    for (const [uid, r] of msgRate) if (r.start < cutoff) msgRate.delete(uid);
  }, 25000);
  wss.on('close', () => clearInterval(interval));

  return wss;
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
}

// 用户彻底离线时，从所有房间的参观集合里移除，避免 Set 无限膨胀。
function removeUserFromAllWatchers(userId) {
  for (const [roomId, watchers] of roomWatchers) {
    watchers.delete(userId);
    if (watchers.size === 0) roomWatchers.delete(roomId);
  }
}

// 房间解散/封盘退出/被 sweep 回收时，通知原参观者回大厅并丢弃订阅。
function endWatchers(roomId, reason) {
  const watchers = roomWatchers.get(roomId);
  if (!watchers || watchers.size === 0) return;
  roomWatchers.delete(roomId);
  for (const uid of watchers) {
    const set = userSockets.get(uid);
    if (!set) continue;
    for (const ws of set) send(ws, { type: 'watch_ended', roomId, reason });
  }
}

// 统计用户已在参观的房间数；关闭的连接也顺手清掉，防止计数虚高。
function countWatchedRooms(userId) {
  let n = 0;
  for (const [roomId, watchers] of roomWatchers) {
    if (!watchers.has(userId)) continue;
    if (!userSockets.has(userId)) {
      watchers.delete(userId);
      if (watchers.size === 0) roomWatchers.delete(roomId);
      continue;
    }
    n++;
  }
  return n;
}

// Phase 1 块4：出牌错误的稳定结构化 code。内核 game.js（P-2 锁定）只返回中文文案，
// 这里做文案→code 映射，不碰内核；前端据此判断「是否保留选中+亮重选」，不再用中文正则。
// 老客户端忽略 code、只读 message，行为不变；新客户端优先读 code。
export function errorCode(err) {
  if (!err) return 'UNKNOWN';
  if (err === '不是合法牌型') return 'ILLEGAL_PATTERN';
  if (err === '管不上这手牌') return 'CANNOT_BEAT';
  if (err === '未选择牌' || err === '有重复的牌' || err === '手牌里没有这张') return 'BAD_CARDS';
  if (err === '没轮到你' || err === '不在出牌阶段' || err === '你已出完' || err === '你是领出方，不能过') return 'NOT_YOUR_TURN';
  if (err.includes('进贡') || err.includes('还贡') || err === '你没有这张牌') return 'TRIBUTE_STATE';
  return 'ROOM_STATE';
}

// 出牌/不要的单播回执：把客户端带的 seq 原样带回，让前端不用等 15s 兜底。
// 只对合法整数 seq 回执；缺失/非法则忽略（老客户端不发 seq，保持兼容）。
function ackAction(ws, msg, action, ok, error) {
  if (!Number.isInteger(msg.seq)) return;
  const ack = { type: 'action_ack', seq: msg.seq, action, ok: !!ok };
  if (!ok && error) { ack.error = error; ack.code = errorCode(error); }
  send(ws, ack);
}

// 错误提示：老客户端只读 message；新客户端读 code。两者同发，向后兼容。
function sendError(ws, message) {
  send(ws, { type: 'error', message, code: errorCode(message) });
}

// 3C-1c：轻表情——服务端只认表情 ID（前端按主题映射成不同 emoji），不依赖主题。
// 白名单：友好语义，无挑衅；主题化展示在前端完成，服务端零主题耦合（红线）。
const EMOTE_CODES = ['cheers', 'like', 'clap', 'think', 'cheer', 'thanks'];
const EMOTE_COOLDOWN_MS = 3000;   // 同表情冷却
const EMOTE_PER_MATCH = 10;       // 每人每局上限
const emoteState = new Map();     // userId -> { code, lastTs, count, matchId }

// 纯判定：返回 'ok' | 'cooldown' | 'limit'；调用方负责更新状态与广播。
export function emoteAllowed(st, code, matchId, now) {
  if (!EMOTE_CODES.includes(code)) return 'invalid';
  const s = st && typeof st === 'object' ? st : { code: null, lastTs: 0, count: 0, matchId: null };
  if (s.matchId !== matchId) return 'ok';       // 换局不限
  if (s.code === code && now - s.lastTs < EMOTE_COOLDOWN_MS) return 'cooldown';
  if (s.count >= EMOTE_PER_MATCH) return 'limit';
  return 'ok';
}

function broadcast(room, obj, filter = null) {
  for (const seat of room.seats) {
    if (!seat?.userId) continue;
    const set = userSockets.get(seat.userId);
    if (!set) continue;
    for (const ws of set) {
      if (filter && !filter(ws, seat)) continue;
      const state = room.publicState(seat.userId);
      send(ws, { ...obj, room: state });
    }
  }
  // 参观者不在座位上，只拿以自己 userId 算出的公开状态（mySeat=-1、myHand=null）。
  // 必须按 userId 各自调用 publicState：座位玩家每人一份，旁观者同理，绝不共享对象。
  const watchers = roomWatchers.get(room.id);
  if (!watchers) return;
  for (const uid of watchers) {
    const set = userSockets.get(uid);
    if (!set) continue;
    const state = room.publicState(uid);
    for (const ws of set) {
      // filter 只用于「排除退出者」，旁观者没有座位，传 null 即可。
      if (filter && !filter(ws, null)) continue;
      send(ws, { ...obj, room: state });
    }
  }
}

// 任何来自客户端的房间里动作都算活跃
function touchRoom(room) {
  if (room && typeof room.touch === 'function') room.touch();
}

// 慢操作打点：只在耗时超过阈值时记一行，正常路径零输出、零开销（一次减法）。
// 为什么需要：2026-12-07 实测出牌往返里出现过 14.7s / 11.7s 的离群值，
// 但服务端当时没有任何耗时日志，无法判断慢在决策、落库还是广播。
// 阈值取 500ms（正常处理约 4ms，超过 100 倍必是异常）。
const SLOW_OP_MS = Number(process.env.GD_SLOW_OP_MS || 500);
function logSlowOp(name, t0, extra) {
  const ms = performance.now() - t0;
  if (ms < SLOW_OP_MS) return;
  const detail = extra ? ' ' + Object.entries(extra).map(([k, v]) => `${k}=${v}`).join(' ') : '';
  console.warn(`[slow] ${name} ${ms.toFixed(1)}ms${detail}`);
}

function sendRoom(room, userId) {
  const set = userSockets.get(userId);
  if (!set) return;
  const state = room.publicState(userId);
  for (const ws of set) send(ws, { type: 'room', room: state });
}

// ── 房间权限 helper（架构纪律：权限判断收敛，不在每个 case 里散写 if）──
// 两个 helper 都返回 { ok, room?, error? }，调用方统一 `const chk = ...; if (!chk.ok) return ...`。
// 房主判定以 room.hostId 为准（与 Room.dissolve/updateAISettings 同源），
// 座位判定以 room.seatOf(userId) >= 0 为准，避免「已登录即能操作任意房间」。
function assertInSeat(ws, room) {
  if (!room) return { ok: false, error: '房间不存在' };
  if (room.seatOf(ws.userId) < 0) return { ok: false, error: '你不在这个房间' };
  return { ok: true, room };
}
function assertHost(ws, room) {
  const inSeat = assertInSeat(ws, room);
  if (!inSeat.ok) return inSeat;
  if (room.hostId !== ws.userId) return { ok: false, error: '只有房主可以操作' };
  return { ok: true, room };
}
// A/B：封盘中的房间不允许开局/重开整场，必须先 resume。
function assertNotPaused(room) {
  if (room.status === 'paused') return { ok: false, error: '牌局已封盘，请先恢复' };
  return { ok: true, room };
}

// E：定时器回调的存活校验。Lobby.remove() 会对同一个房间对象调用 dispose()，
// 置 disposed=true 并清掉所有定时器；在途回调闭包持有的正是这个对象，
// 所以检查 disposed 即可判定「房间已回收」，无需耦合到某个 Lobby 实例
// （自检脚本会自建 Lobby，不能依赖 ws 模块内的单例 lobby）。
function roomAlive(room) {
  return !!room && !room.disposed;
}

function handleMessage(ws, msg) {
  // F：JSON 解析成功也可能是非对象（"null"/123/"str"）。此前 const {type}=msg
  // 在 try 外、且未判类型，发个 null 就抛 TypeError 被 uncaughtException 吞掉。
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return send(ws, { type: 'error', message: '消息格式无效' });
  }
  try {
    const { type } = msg;
    switch (type) {
      case 'ping':
        send(ws, { type: 'pong' });
        break;

      case 'list_rooms':
        send(ws, { type: 'rooms', rooms: lobby.list(ws.userId) });
        break;

      // 3B-B1：按账号定位「我还在进行的对局」，供换设备/清缓存后一键续上。
      // 只读：不 join、不改状态，只回执房间坐标与进度。
      case 'my_active_room': {
        const active = lobby.activeRoomFor(ws.userId);
        send(ws, { type: 'my_active_room', room: active });
        break;
      }

      // 列出生产可选的 AI 引擎（v3/v2），供客户端在创建房间/改设置时展示与选择。
      case 'get_engines':
        send(ws, { type: 'engines', engines: listEngines() });
        break;

      // 只读参观：只看进行中的牌局实况，绝不亮任何人的手牌。
      case 'watch_room': {
        const roomId = msg.roomId;
        if (typeof roomId !== 'string' || !roomId) {
          return send(ws, { type: 'error', message: '房间号无效' });
        }
        const room = lobby.get(roomId);
        if (!room || room.status !== 'playing') {
          return send(ws, { type: 'error', message: '房间不存在或牌局未在进行中' });
        }
        // 在座者不能参观：防止同一人同时以玩家和旁观者两种身份出现。
        if (room.seatOf(ws.userId) >= 0) {
          return send(ws, { type: 'error', message: '你已在牌桌上，不能参观' });
        }
        // 上限 8 个：防止滥用（反复订阅不同房间堆积内存）。
        if (!roomWatchers.has(roomId)) {
          if (countWatchedRooms(ws.userId) >= 8) {
            return send(ws, { type: 'error', message: '参观房间数已达上限' });
          }
          roomWatchers.set(roomId, new Set());
        }
        roomWatchers.get(roomId).add(ws.userId);
        send(ws, { type: 'watch_joined', roomId });
        // 立刻补一份当前状态，前端无需等下一次广播即可渲染。
        send(ws, { type: 'room', room: room.publicState(ws.userId) });
        break;
      }

      case 'unwatch_room': {
        const roomId = msg.roomId;
        if (typeof roomId !== 'string' || !roomId) {
          return send(ws, { type: 'error', message: '房间号无效' });
        }
        const watchers = roomWatchers.get(roomId);
        if (watchers) {
          watchers.delete(ws.userId);
          if (watchers.size === 0) roomWatchers.delete(roomId);
        }
        send(ws, { type: 'watch_left', roomId });
        break;
      }

      case 'create_room': {
        const room = lobby.create({ host: ws.user, level: msg.level || '2', aiTier: msg.aiTier, aiEngine: sanitizeEngineId(msg.aiEngine || DEFAULT_ENGINE), aiStyle: msg.aiStyle || DEFAULT_ROOM_STYLE, aiStyleOnTimeout: !!msg.aiStyleOnTimeout });
        const host = freshProfile(ws.userId) || { nickname: ws.user.nickname, avatar: avatarChar(ws.user.avatar) };
        room.seats[0] = {
          userId: ws.userId,
          name: host.nickname,
          avatar: host.avatar,
          isAI: false,
          connected: true,
        };
        send(ws, { type: 'room_created', roomId: room.id });
        sendRoom(room, ws.userId);
        broadcastRoomList();
        recordActivity('room_create', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { level: room.level, aiTier: room.aiTier, aiEngine: room.engine },
        });
        break;
      }

      case 'update_room_settings': {
        // 房主即时改 AI 档位/引擎：对当前对局立即生效（AI 每次决策都读 room 字段）
        const room = lobby.get(msg.roomId);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        touchRoom(room);
        const res = room.updateAISettings(ws.userId, {
          aiTier: msg.aiTier,
          aiEngine: msg.aiEngine,
          aiStyle: msg.aiStyle,
          aiStyleOnTimeout: msg.aiStyleOnTimeout,
        });
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        if (res.changed) {
          saveRoom(room);
          // 广播完整 room 状态（前端 handleWS 只认带 room 字段的消息，裸 room_update 无效）
          for (const uid of room.seats.filter((s) => s && s.userId).map((s) => s.userId)) {
            sendRoom(room, uid);
          }
          broadcastRoomList();
          recordActivity('room_settings_change', {
            actorType: 'user',
            actorId: ws.userId,
            targetType: 'room',
            targetId: room.id,
            detail: {
              roomId: room.id,
              aiTier: res.aiTier,
              aiEngine: res.aiEngine,
              aiStyle: res.aiStyle,
              aiStyleOnTimeout: !!res.aiStyleOnTimeout,
            },
          });
        }
        send(ws, {
          type: 'room_settings_updated',
          aiTier: res.aiTier, aiEngine: res.aiEngine, aiStyle: res.aiStyle,
          aiStyleOnTimeout: !!res.aiStyleOnTimeout,
          deferred: !!res.deferred, skipped: res.skipped || [],
        });
        return;
      }

      case 'join_room': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });

        // 已在座：等待中允许换到别的空位（选座），否则回到自己的座位。
        // 以前无论是否带 seat 都直接回原位，导致 waiting 里点选座无效，
        // 新进房的人被默认塞在下家后换不动。
        // 以前只处理 playing 和 paused，等待中的满员房（1 真人 + 3 AI）会被
        // 当成抢座而报「没有空位」，导致自己进不去自己的房间。
        let mySeat = room.seatOf(ws.userId);
        if (mySeat >= 0 && Number.isInteger(msg.seat)) {
          if (room.status !== 'waiting') {
            return send(ws, { type: 'error', message: '牌局已开始，不能换座' });
          }
          const prof = freshProfile(ws.userId) || { nickname: ws.user.nickname, avatar: avatarChar(ws.user.avatar) };
          const res = room.sit(ws.userId, prof.nickname, msg.seat, prof.avatar);
          if (!res.ok) return send(ws, { type: 'error', message: res.error });
          mySeat = res.seat;
          broadcast(room, { type: 'room_update' });
          broadcastRoomList();
          recordActivity('room_join', {
            actorType: 'user',
            actorId: ws.userId,
            targetType: 'room',
            targetId: room.id,
            detail: { roomId: room.id, seat: mySeat, switched: true },
          });
        }
        if (mySeat >= 0) {
          room.seats[mySeat].connected = true;
          // 重进时刷新昵称/头像，否则改了资料座位上还是旧的
          const me2 = freshProfile(ws.userId);
          if (me2) {
            room.seats[mySeat].name = me2.nickname || room.seats[mySeat].name;
            room.seats[mySeat].avatar = me2.avatar;
          }
          // 服务重启后从库里恢复的进行中牌局，人一回来就把 AI 的回合续上
          // 必须先调度（它会设 tributeDeadline），再下发状态，前端才能拿到倒计时起点
          if (room.status === 'playing') { scheduleAI(room); scheduleTributeAI(room); }
          send(ws, { type: 'room', room: room.publicState(ws.userId) });
          break;
        }

        // 不在座：按房间状态给出明确原因，别让用户只看到「进不去」
        if (room.status === 'paused') {
          return send(ws, { type: 'error', message: '该房间已封盘，只有原玩家能恢复' });
        }
        if (room.status === 'playing') {
          return send(ws, { type: 'error', message: '该房间正在对局中，暂时不能加入' });
        }
        // 一局打完停在结算界面：这是别人的场次，等下一局，别塞人进去
        if (room.status === 'finished') {
          return send(ws, { type: 'error', message: '这一局已结束，房间里正在等下一局' });
        }
        if (room.seats.filter(Boolean).length >= 4) {
          return send(ws, { type: 'error', message: '房间已满（4 人）' });
        }

        const prof = freshProfile(ws.userId) || { nickname: ws.user.nickname, avatar: avatarChar(ws.user.avatar) };
        const res = room.sit(ws.userId, prof.nickname, msg.seat, prof.avatar);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        broadcast(room, { type: 'room_update' });
        broadcastRoomList();
        recordActivity('room_join', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { roomId: room.id, seat: res.seat, switched: false },
        });
        break;
      }

      case 'dissolve_room': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        const chk = room.dissolve(ws.userId, 'host');
        if (!chk.ok) return send(ws, { type: 'error', message: chk.error });
        broadcast(room, { type: 'room_dissolved', roomId: room.id });
        endWatchers(room.id, 'dissolved');
        lobby.remove(room.id);
        broadcastRoomList();
        recordActivity('room_dissolve', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { roomId: room.id },
        });
        return;
      }
      case 'leave_room': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return;
        const res = room.leave(ws.userId);
        // 只通知还留在房里的人：退出者自己已经回大厅，
        // 再收到「已封盘」画面会被拽回牌桌（他点的是退出）。
        const others = (target) => target !== ws;
        if (res?.suspended) {
          send(ws, { type: 'info', message: '牌局已自动封盘，随时可以回来恢复' });
          broadcast(room, { type: 'suspended' }, others);
          // 封盘后不再进行，参观到此为止。
          endWatchers(room.id, 'ended');
        } else {
          broadcast(room, { type: 'room_update' }, others);
        }
        broadcastRoomList();
        recordActivity('room_leave', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { roomId: room.id, suspended: !!res?.suspended },
        });
        break;
      }

      // 房主请离玩家：仅非对局态，服务端硬拦 playing。
      case 'kick_player': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        const perm = assertHost(ws, room);
        if (!perm.ok) return send(ws, { type: 'error', message: perm.error });
        const res = room.kickPlayer(ws.userId, Number(msg.targetUserId));
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        // 通知被踢者（其所有在线设备）回大厅
        const kickedSockets = userSockets.get(Number(msg.targetUserId));
        if (kickedSockets) {
          for (const kws of kickedSockets) {
            send(kws, { type: 'kicked', roomId: room.id, message: `你已被房主请离房间「${res.name || ''}」` });
          }
        }
        broadcast(room, { type: 'room_update' });
        broadcastRoomList();
        recordActivity('room_kick', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { targetUserId: Number(msg.targetUserId) },
        });
        break;
      }

      // 转让房主：仅非对局态，目标须为座位上真人。
      case 'transfer_host': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        const perm = assertHost(ws, room);
        if (!perm.ok) return send(ws, { type: 'error', message: perm.error });
        const res = room.transferHost(ws.userId, Number(msg.targetUserId));
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        broadcast(room, { type: 'room_update' });
        broadcastRoomList();
        recordActivity('room_transfer_host', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { newHostId: Number(msg.targetUserId) },
        });
        break;
      }

      case 'start_game': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        // A：必须在座且为房主（seat 0），封盘房先恢复再开。
        const perm = assertHost(ws, room);
        if (!perm.ok) { ackAction(ws, msg, 'start', false, perm.error); return send(ws, { type: 'error', message: perm.error }); }
        const pauseChk = assertNotPaused(room);
        if (!pauseChk.ok) { ackAction(ws, msg, 'start', false, pauseChk.error); return send(ws, { type: 'error', message: pauseChk.error }); }
        const res = room.start(msg.seed);
        if (!res.ok) { ackAction(ws, msg, 'start', false, res.error); return send(ws, { type: 'error', message: res.error }); }
        room._decisionContexts = {};   // 新局：清空逐手决策上下文
        recordMatchStart(room);   // 开局即落「进行中」记录，重启/崩溃也不丢局
        saveRoom(room);
        ackAction(ws, msg, 'start', true);
        broadcast(room, { type: 'game_started' });
        broadcastRoomList();
        scheduleAI(room);
        scheduleTributeAI(room);
        recordActivity('match_start', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'match',
          targetId: room.matchId ? String(room.matchId) : null,
          detail: { roomId: room.id, matchId: room.matchId, roundNo: room.roundNo, kind: 'start' },
        });
        break;
      }


      case 'suspend_room': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        const res = room.suspend(ws.userId, ws.user?.nickname || ws.user?.username);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        broadcast(room, { type: 'suspended', data: room.publicState() });
        broadcastRoomList();
        recordActivity('room_suspend', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { roomId: room.id },
        });
        return;
      }
      case 'resume_room': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        const res = room.resume(ws.userId);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        broadcast(room, { type: 'resumed', data: room.publicState() });
        broadcastRoomList();
        // 恢复后立刻续上 AI 的回合（含进贡阶段）
        scheduleAI(room);
        scheduleTributeAI(room);
        recordActivity('room_resume', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'room',
          targetId: room.id,
          detail: { roomId: room.id },
        });
        return;
      }
      case 'restart_match': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        // B：重开整场会清空 roundNo/teamLevels/matchScores 并覆盖库快照，仅房主可为；
        // 封盘进度同样必须先恢复再重开，否则被整体覆盖。
        const perm = assertHost(ws, room);
        if (!perm.ok) { ackAction(ws, msg, 'start', false, perm.error); return send(ws, { type: 'error', message: perm.error }); }
        const pauseChk = assertNotPaused(room);
        if (!pauseChk.ok) { ackAction(ws, msg, 'start', false, pauseChk.error); return send(ws, { type: 'error', message: pauseChk.error }); }
        const res = room.restartMatch(msg.seed);
        if (!res.ok) { ackAction(ws, msg, 'start', false, res.error); return send(ws, { type: 'error', message: res.error }); }
        room._decisionContexts = {};   // 新的一场：清空逐手决策上下文
        room.matchId = null;      // 新的一场：丢弃上一局记录句柄
        recordMatchStart(room);   // 开局即落库
        saveRoom(room);
        ackAction(ws, msg, 'start', true);
        broadcast(room, { type: 'game_started' });
        broadcastRoomList();
        scheduleAI(room);
        scheduleTributeAI(room);
        recordActivity('match_start', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'match',
          targetId: room.matchId ? String(room.matchId) : null,
          detail: { roomId: room.id, matchId: room.matchId, roundNo: room.roundNo, kind: 'restart' },
        });
        break;
      }

      case 'next_game': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) { ackAction(ws, msg, 'next', false, '房间不存在'); return send(ws, { type: 'error', message: '房间不存在' }); }
        if (room.seatOf(ws.userId) < 0) {
          ackAction(ws, msg, 'next', false, '你不在这个房间');
          return send(ws, { type: 'error', message: '你不在这个房间' });
        }
        const res = room.nextRound(msg.seed);
        if (!res.ok) { ackAction(ws, msg, 'next', false, res.error); return send(ws, { type: 'error', message: res.error }); }
        room._decisionContexts = {};   // 新一局：清空逐手决策上下文
        room.matchId = null;      // 新一局：丢弃上局句柄
        recordMatchStart(room);   // 开局即落库
        saveRoom(room);
        ackAction(ws, msg, 'next', true);
        broadcast(room, { type: 'game_started' });
        broadcastRoomList();
        scheduleAI(room);
        scheduleTributeAI(room);
        recordActivity('match_start', {
          actorType: 'user',
          actorId: ws.userId,
          targetType: 'match',
          targetId: room.matchId ? String(room.matchId) : null,
          detail: { roomId: room.id, matchId: room.matchId, roundNo: room.roundNo, kind: 'next' },
        });
        break;
      }

      case 'tribute': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room || !room.game) return;
        if (room.game.phase !== PHASE.TRIBUTE) {
          return send(ws, { type: 'error', message: '当前不是进贡阶段' });
        }
        const seat = room.seatOf(ws.userId);
        if (seat < 0) return send(ws, { type: 'error', message: '你不在桌上' });
        const res = submitTribute(room.game, seat, msg.cardId);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        afterTribute(room, res);
        break;
      }

      case 'play_cards': {
        const __t0 = performance.now();
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        // 拒绝路径也回执（ok:false），让前端立即解锁而不是等 15s。
        // 注意：error 消息仍照发（老客户端靠它提示），ack 是新增的第 4 条路径。
        if (!room || !room.game) {
          ackAction(ws, msg, 'play', false, '房间不存在或牌局未开始');
          return sendError(ws, '房间不存在或牌局未开始');
        }
        if (room.status === 'paused') {
          ackAction(ws, msg, 'play', false, '牌局已封盘，先恢复再出牌');
          return sendError(ws, '牌局已封盘，先恢复再出牌');
        }
        const seat = room.seatOf(ws.userId);
        if (seat < 0) {
          ackAction(ws, msg, 'play', false, '你不在桌上');
          return sendError(ws, '你不在桌上');
        }
        // 先在 cancel 前取当回合建议快照：cancelTurnTimer 会把 turnSuggestion 清成 null，
        // 若在之后读，captureDecision 的 suggestion 永远为 null（真人的 E4/E5 判据据此失效）。
        // 只挪取值时序，不改托管/出牌逻辑；点牌接管后 turnSuggestion 已被 turnTouch 清空，
        // 此时本快照自然为 null——玩家已手动接管，语义正确。
        const servedSug = room.turnSuggestion && room.turnSuggestion.seat === seat ? room.turnSuggestion : null;
        // C：cancelTurnTimer 必须在 play() 判定 res.ok 之后。此前失败分支直接 return，
        // 定时器与建议已被清掉却没有任何重排，回合永久卡死在这个座位。
        // 注意 servedSug 仍在 cancel 前取值（captureDecision 依赖它，见上方注释）。
        captureDecision(room, seat, {
          action: 'play', cards: msg.cards,
          info: identify(msg.cards, room.game.level),
          suggestion: servedSug, isHuman: true,
        });
        const res = play(room.game, seat, msg.cards, 'play');
        if (!res.ok) {
          logSlowOp('play_cards.reject', __t0, { roomId: msg.roomId, seat, err: res.error });
          ackAction(ws, msg, 'play', false, res.error);
          return sendError(ws, res.error);
        }
        cancelTurnTimer(room, seat);   // 出牌成功，取消本回合托管
        captureHumanAction({ roomId: msg.roomId, seat, action: 'play', cards: msg.cards, suggestion: servedSug });
        afterAction(room, res);
        ackAction(ws, msg, 'play', true);
        logSlowOp('play_cards', __t0, { roomId: msg.roomId, seat, cards: (msg.cards || []).length });
        break;
      }

      case 'pass': {
        const __t0 = performance.now();
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room || !room.game) {
          ackAction(ws, msg, 'pass', false, '房间不存在或牌局未开始');
          return sendError(ws, '房间不存在或牌局未开始');
        }
        if (room.status === 'paused') {
          ackAction(ws, msg, 'pass', false, '牌局已封盘，先恢复再出牌');
          return sendError(ws, '牌局已封盘，先恢复再出牌');
        }
        const seat = room.seatOf(ws.userId);
        if (seat < 0) {
          ackAction(ws, msg, 'pass', false, '你不在桌上');
          return sendError(ws, '你不在桌上');
        }
        // 同 play 分支：cancel 前取建议快照，避免 captureDecision 拿到 null。
        const servedSug = room.turnSuggestion && room.turnSuggestion.seat === seat ? room.turnSuggestion : null;
        // C：同 play_cards —— cancel 挪到 res.ok 之后，非法 pass 不再清掉托管导致卡死。
        captureDecision(room, seat, { action: 'pass', cards: [], info: null, suggestion: servedSug, isHuman: true });
        const res = play(room.game, seat, null, 'pass');
        if (!res.ok) {
          logSlowOp('pass.reject', __t0, { roomId: msg.roomId, seat, err: res.error });
          ackAction(ws, msg, 'pass', false, res.error);
          return sendError(ws, res.error);
        }
        cancelTurnTimer(room, seat);   // 不要成功，取消本回合托管
        captureHumanAction({ roomId: msg.roomId, seat, action: 'pass', cards: null, suggestion: servedSug });
        afterAction(room, res);
        ackAction(ws, msg, 'pass', true);
        logSlowOp('pass', __t0, { roomId: msg.roomId, seat });
        break;
      }

      case 'select_cards': {
        // 玩家手动点牌：视为在线操作，取消本回合托管（倒计时与自动出牌全停）
        const room = lobby.get(msg.roomId);
        if (!room) return;
        const seat = room.seatOf(ws.userId);
        if (seat >= 0) turnTouch(room, seat);
        break;
      }

      case 'analysis': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room || !room.game) return;
        const seat = room.seatOf(ws.userId);
        // 参观者不在座位上：明确拒绝，避免用内核算牌接口窥探他人手牌。
        if (seat < 0) return send(ws, { type: 'error', message: '你不在桌上' });
        // 只在本人回合提供建议，避免替别人算牌
        if (room.game.currentSeat !== seat) {
          return send(ws, { type: 'error', message: '只能在你自己的回合分析' });
        }
        if (room.game.phase !== PHASE.PLAYING) {
          return send(ws, { type: 'error', message: '牌局未在进行中' });
        }
        send(ws, { type: 'analysis', data: analyzeFor(room.game, seat, msg.tier || 3, sanitizeEngineId(room.engine)) });
        break;
      }

      // 3C-1c：轻表情——一点即发、广播同房。静音由接收方前端处理，服务端不碰。
      case 'emote': {
        const room = lobby.get(msg.roomId);
        if (!room || !room.game) return;
        const seat = room.seatOf(ws.userId);
        if (seat < 0) return send(ws, { type: 'error', message: '你不在桌上' });
        // 局阶段限制：只在牌局进行中可发（发牌/封盘/结束后禁发，避免集中刷屏）
        if (room.status !== 'playing' || room.game.phase !== PHASE.PLAYING) return;
        const code = msg.code;
        const now = Date.now();
        const st = emoteState.get(ws.userId) || { code: null, lastTs: 0, count: 0, matchId: null };
        const verdict = emoteAllowed(st, code, room.matchId, now);
        if (verdict === 'invalid') return send(ws, { type: 'error', message: '表情不存在' });
        if (verdict === 'cooldown' || verdict === 'limit') return;  // 限流静默丢弃
        const next = { code, lastTs: now, count: (st.matchId === room.matchId ? st.count : 0) + 1, matchId: room.matchId };
        emoteState.set(ws.userId, next);
        // 广播给同房座位玩家（旁观者也可见，不泄露手牌）
        broadcast(room, { type: 'emote', seat, code, from: room.seats[seat]?.name || '' });
        break;
      }

      default:
        send(ws, { type: 'error', message: `未知指令 ${type}` });
    }
  } catch (err) {
    console.error('[ws error]', err);
    send(ws, { type: 'error', message: '服务器内部错误' });
  }
}

// 进贡一步完成后的收尾：落库、广播、驱动下一位（含 AI / 超时托管）
function afterTribute(room, res) {
  room.tributeDeadline = null;
  clearTimeout(room._tributeTimer);
  saveRoom(room);
  if (res.done) {
    broadcast(room, { type: 'tribute_done' });
    broadcast(room, { type: 'game_started' });
    scheduleAI(room);
  } else {
    broadcast(room, { type: 'tribute_step' });
    scheduleTributeAI(room);
  }
}

// 进贡阶段的 AI 代选 + 真人超时托管
function scheduleTributeAI(room) {
  if (!room.game || room.game.phase !== PHASE.TRIBUTE) return;
  if (room.status === 'paused') return;
  const t = room.game.tributeTask;
  if (!t) return;
  const seat = t.from;
  const p = room.seats[seat];
  const delay = p && p.isAI ? (600 + Math.random() * 600) : 30000;  // AI 快，真人给 30 秒
  room.tributeDeadline = (p && p.isAI) ? null : (Date.now() + delay);
  clearTimeout(room._tributeTimer);
  room._tributeTimer = setTimeout(() => {
    if (!roomAlive(room)) return;
    if (!room.game || room.game.phase !== PHASE.TRIBUTE) return;
    if (room.status === 'paused') return;
    if (!room.game.tributeTask || room.game.tributeTask.from !== seat) return;
    // 贡还选牌走引擎知识层（v2 有三原则/双模式；无 decideTribute 的引擎回退内置 aiTributeCard）
    const eng = getEngine(sanitizeEngineId(room.engine));
    let card = null;
    // C4 贡还决策来源可观测性（纯记录，不触发第二次决策、不改选牌）：
    // eng.decideTribute 命中即共享策略（v3 内部已按 GD_V3_TRIBUTE_REUSE 开关决定
    // 是否返回共享策略结果），返回 null 时走内置 aiTributeCard 兜底。
    let tributeSource = 'aiTributeCard-fallback';
    if (typeof eng.decideTribute === 'function') {
      const r = eng.decideTribute(room.game, seat);
      card = r && r.card ? r.card : null;
      if (card) tributeSource = 'shared-tribute-strategy';
    }
    if (!card) card = aiTributeCard(room.game, seat);
    if (!card) return;
    // 贡还行动在 game.history 中的 seq === 此刻 history.length，与 match_actions 对齐。
    captureDecision(room, seat, {
      action: room.game.tributeTask?.kind || 'tribute',
      cards: [card], info: null, suggestion: null, isHuman: false,
      tributeSource,
    });
    const res = submitTribute(room.game, seat, card.id);
    if (res.ok) afterTribute(room, res);
  }, delay);
  room._tributeTimer.unref?.();
}

function afterAction(room, res) {
  // E：房间已回收就不再落库/广播/排新定时器，避免复活。
  if (!roomAlive(room)) return;
  const __t0 = performance.now();
  saveRoom(room);
  const __tSave1 = performance.now();
  if (res.finished) {
    try {
      room.finishRound();
    } catch (err) {
      console.error('[finishRound error]', err);
      room.status = 'finished';
    }
    try {
      recordMatch(room);
    } catch (err) {
      console.error('[recordMatch error]', err);
    }
    saveRoom(room);
    broadcast(room, { type: 'game_finished' });
    broadcastRoomList();
    logSlowOp('afterAction.finished', __t0, { roomId: room.id, save1: (__tSave1 - __t0).toFixed(1) });
    return;
  }
  broadcast(room, { type: 'action_done' });
  const __tBcast = performance.now();
  scheduleAI(room);
  logSlowOp('afterAction', __t0, {
    roomId: room.id,
    save1: (__tSave1 - __t0).toFixed(1),
    bcast: (__tBcast - __tSave1).toFixed(1),
    sched: (performance.now() - __tBcast).toFixed(1),
  });
}

// 真人回合超时托管：20 秒按 3 档建议自动出牌（P1-A：原 5 档同步 MCTS 卡顿，降为 3 档）。
// 15 秒时前端会「模拟人工选中」建议牌（可反悔），20 秒服务端真正执行。
// P1-C：建议计算异步化——决策从 WS/afterAction 调用栈挪到 setTimeout(0)，不阻塞广播。
const HUMAN_TURN_MS = 20000;

function scheduleAITurn(room) {
  if (!room.game || room.game.phase !== PHASE.PLAYING) return;
  if (room.status === 'paused') return;
  const g = room.game;
  const seat = g.currentSeat;
  const p = room.seats[seat];
  if (!p || p.isAI) return;   // 只管真人回合

  // 清掉上一回合残留的托管（含静默重进窗口）+ 作废旧代次，杜绝过期建议复活
  clearTurnTimers(room);
  room._turnGen = (room._turnGen || 0) + 1;
  const gen = room._turnGen;
  clearTimeout(room._turnSuggestTimer);
  // 异步计算：setTimeout(0) 让出调用栈；计算体在 publishTurnSuggestion 内。
  // 用箭头闭包捕获 seat/gen；房间对象本身可变，回调内再核对代次与回合。
  room._turnSuggestTimer = setTimeout(() => publishTurnSuggestion(room, seat, gen), 0);
  room._turnSuggestTimer.unref?.();
}

// P1-C：真正算建议并发布。只有代次仍有效、仍是同一回合、仍是真人回合时才发布；
// 任何玩家出牌 / 手动接管 / 新回合都会 ++_turnGen 使这里失效。
function publishTurnSuggestion(room, seat, gen) {
  if (gen !== room._turnGen) return;
  if (!room.game || room.game.phase !== PHASE.PLAYING) return;
  if (room.status === 'paused') return;
  if (room.game.currentSeat !== seat) return;
  const p = room.seats[seat];
  if (!p || p.isAI) return;
  const g = room.game;

  // 按 3 档算建议（P1-A 提速：tier5 同步 MCTS 6~7s 卡住 afterAction，tier3 仅 1~11ms），
  // 供前端显示 + 15 秒模拟选中 + 20 秒托管执行。
  // 不变量（L1-3c 起）：**界面亮着的牌 === 托管真正打出的牌**（turnSuggestion 就是那一手，
  // 下方 _turnTimer 直接照它出牌，绝不重算）。
  // 取值规则：
  //   · 开关关（默认）→ 建议中立：decideWith(engine, g, seat, 3)，不带 style。
  //     L1-3 的中立理由仍成立：建议不是某个 AI 的行棋；若把房间 AI 风格接进来，
  //     AI 的偏好会污染给真人的建议（玩家会误以为那是自己该走的最优手）。
  //     此分支与 L1-3b 同构（同一函数、同一档位口径），仅档位由 5→3（P1-A）。
  //   · 开关开（房主显式开启 aiStyleOnTimeout）→ 建议本身就按房间风格给：
  //     decideWithAxes(..., 3, normalizeStyle(room.aiStyle ?? DEFAULT_ROOM_STYLE))。
  //     这是 L1-3c 的**设计变更**（用户裁决）：「建议中立」在开关开时不再成立——此时托管是
  //     「房间 AI 替玩家落子」，风格必须生效，而界面又必须与出牌一致，所以建议跟着风格走。
  //     注意 L1-3 的另一条决定不受影响：analyzeFor（算牌）仍恒中立，见下方注释。
  let suggestion, action;
  try {
    const styleOn = !!room.aiStyleOnTimeout;
    const mv = styleOn
      ? decideWithAxes(sanitizeEngineId(room.engine), g, seat, 3,
          normalizeStyle(room.aiStyle ?? DEFAULT_ROOM_STYLE))
      : decideWith(sanitizeEngineId(room.engine), g, seat, 3);
    suggestion = (mv.cards || []).map((c) => c.id);
    action = mv.action === 'play' ? 'play' : 'pass';
  } catch (err) {
    // P1-C 兜底：决策异常不能让回合卡死（20s 无托管）；退化为过牌建议，
    // 仍走同一发布路径，界面与托管依然同源（亮过牌、出过牌）。
    console.error('[turn-suggest] 决策失败，回落 pass', err);
    suggestion = [];
    action = 'pass';
  }
  if (gen !== room._turnGen) return;   // 决策期间被作废（玩家出牌/接管/换回合）
  room.turnDeadline = Date.now() + HUMAN_TURN_MS;   // P1-C：从发布时刻起算 20s
  room.turnSuggestion = { seat, action, cards: suggestion };
  // L1-4 采集（opt-in，默认关）：纯记录建议牌 + 局面指纹，不调用任何决策函数、零副作用。
  // 真人出牌时在 play_cards/pass 处对齐落盘；离线用干净子进程跑旋钮扫描（见 tools/style_scan.mjs）。
  captureSuggestion({
    roomId: room.id, seat, game: g,
    tier: 5, roomTier: room.aiTier ?? 4, engine: sanitizeEngineId(room.engine),
    // 记原始风格值；归一化留给离线端，避免在此重复引用 DEFAULT_ROOM_STYLE（K 组静态断言）
    style: room.aiStyleOnTimeout ? room.aiStyle : null,
    suggestion: { action, cards: suggestion },
  });
  room.turnLocked = false;   // 15 秒后锁定：前端模拟选中用的就是这手牌，出牌也用它，保证一致

  // 15 秒时刻锁定建议：之后前端展示的选中牌 = 服务端将要出的牌，绝不再重算
  room._turnLockTimer = setTimeout(() => {
    if (!room.game || room.game.phase !== PHASE.PLAYING) return;
    if (room.status === 'paused') return;
    if (room.game.currentSeat !== seat) return;
    room.turnLocked = true;
  }, HUMAN_TURN_MS - 5000);
  room._turnLockTimer.unref?.();

  // 把建议与 deadline 下发给该座位本人（含绝对 deadline，重连不乱）
  const set = p.userId ? userSockets.get(p.userId) : null;
  if (set) {
    for (const ws of set) {
      send(ws, { type: 'turn_timer', deadline: room.turnDeadline, duration: HUMAN_TURN_MS,
                 selectAt: 15000, action, cards: suggestion });
    }
  }

  room._turnTimer = setTimeout(() => runTurnTimer(room, seat), HUMAN_TURN_MS);
  room._turnTimer.unref?.();
}

// 托管到点的真实回调（L1-3c 从内联箭头函数提出来，行为、顺序、返回值处理逐字不变；
// 提出来只为让自检 K5 能直接调它，断言「打出去的 == 建议的那一手」。)
function runTurnTimer(room, seat) {
    // E：房间已被 remove() 回收？就地返回，绝不把已解散房间写回库。
    if (!roomAlive(room)) return;
    if (!room.game || room.game.phase !== PHASE.PLAYING) return;
    if (room.status === 'paused') return;
    if (room.game.currentSeat !== seat) return;   // 玩家已自己出牌
    // 直接出 15 秒锁定的那手建议（前端选中什么就出什么，保证视觉一致）。
    // L1-3c：这里**不再二次计算**——L1-3（C 方案）曾在开关开时用 decideWithAxes 另算一手，
    // 结果界面亮 A/B/C、实际打出 D/E。现在建议本身已按规则生成（开关开 = 风格那一手，
    // 见 scheduleAITurn 头部注释），托管只负责照它落子；重复计算既浪费，也可能因状态变化产生偏差。
    // 开关关 = 与 L1-3b 逐字节等价（原来 else 分支就是这三行）。
    const sug = room.turnSuggestion;
    const hand = room.game.hands[seat];
    const action = sug ? sug.action : 'pass';
    const ids = sug ? sug.cards : [];
    const cards = action === 'play'
      ? ids.map((id) => hand.find((c) => c.id === id)).filter(Boolean)
      : null;
    if (action === 'play' && (!cards || !cards.length)) return;   // 牌已不在手（理论不发生），放弃本轮
    captureDecision(room, seat, {
      action, cards: cards || [], info: action === 'play' ? identify(cards, room.game.level) : null,
      suggestion: sug, isHuman: false,   // 托管落子按真人建议执行，但非真人主动选择
    });
    const res = play(room.game, seat, cards, action);
    room.turnDeadline = null;
    cancelCapture(room.id, seat);   // 托管落子不是真人选择，丢弃待对齐快照
    room.turnSuggestion = null;
    room.turnLocked = false;
    room._turnGen = (room._turnGen || 0) + 1;   // P1-C：本回合结束，任何在途建议作废
    clearTimeout(room._turnSuggestTimer);
    room._turnSuggestTimer = null;
    if (res.ok) {
      broadcast(room, { type: 'auto_played', seat, action });
      afterAction(room, res);
    }
}

// 自检专用导出（L1-3c）：让 tools/check_platform_style.mjs K5 能对真实 Room 跑一遍
// scheduleAITurn / 托管回调，断言 turnSuggestion 与决策函数直接算出的那一手一致。
// 生产代码不调用它；它只是引用本模块内的函数，不改变任何行为。
// fns.play 供 K5 用桩截获「托管真正打出的牌」。
export const __l13cInternals = {
  scheduleAITurn,
  publishTurnSuggestion,   // P1-C：异步发布体，K5 可直接调用验证同源于决策
  runTurnTimer,
  fns: { play },
};

// 玩家自己出牌/过牌后，取消该回合托管
function cancelTurnTimer(room, seat) {
  clearTimeout(room._turnIdleTimer);   // 真正出牌/过牌：静默重进窗口一并取消
  // P1-C：无论建议是否已发布，都作废当前代次 + 撤掉待算定时器；
  // 防止异步决策在玩家出牌后才落地、把旧建议重新点亮。
  room._turnGen = (room._turnGen || 0) + 1;
  clearTimeout(room._turnSuggestTimer);
  room._turnSuggestTimer = null;
  if (room.turnSuggestion && room.turnSuggestion.seat === seat) {
    clearTurnTimers(room);
    room.turnDeadline = null;
    room.turnSuggestion = null;
    room.turnLocked = false;
  }
}

const TURN_IDLE_MS = 10000;   // 手动接管后，10 秒无动静重新进入托管

function clearTurnTimers(room) {
  clearTimeout(room._turnTimer);
  clearTimeout(room._turnLockTimer);
  clearTimeout(room._turnIdleTimer);
  clearTimeout(room._turnSuggestTimer);   // P1-C：连待算的异步建议一起清
  room._turnSuggestTimer = null;
}

// 玩家在倒计时内手动操作（点牌也算）：视为在线，整轮托管取消；
// 之后 10 秒无动静则重新进入托管（每次操作都会重置这个静默窗口）
function turnTouch(room, seat) {
  // P1-C：手动点牌即作废代次（哪怕异步建议还没发布），杜绝稍后复活。
  room._turnGen = (room._turnGen || 0) + 1;
  clearTimeout(room._turnSuggestTimer);
  room._turnSuggestTimer = null;
  if (room.turnSuggestion && room.turnSuggestion.seat === seat) {
    clearTurnTimers(room);
    room.turnDeadline = null;
    room.turnSuggestion = null;
    room.turnLocked = false;
    const p = room.seats[seat];
    const set = p && p.userId ? userSockets.get(p.userId) : null;
    if (set) {
      for (const ws of set) send(ws, { type: 'turn_cancel' });
    }
  }
  clearTimeout(room._turnIdleTimer);
  room._turnIdleTimer = setTimeout(() => {
    if (!roomAlive(room)) return;
    if (!room.game || room.game.phase !== PHASE.PLAYING) return;
    if (room.status === 'paused') return;
    if (room.game.currentSeat !== seat) return;   // 已打出去了/轮次变了
    if (room.turnSuggestion) return;              // 托管已在跑
    scheduleAITurn(room);                          // 重新进入托管
  }, TURN_IDLE_MS);
  room._turnIdleTimer.unref?.();
}

// AI 自动行动
function scheduleAI(room) {
  if (!room.game || room.game.phase !== PHASE.PLAYING) return;
  if (room.status === 'paused') return;   // 封盘中，AI 不动
  const g = room.game;
  const seat = g.currentSeat;
  const p = room.seats[seat];
  if (p && p.isAI) {
    // E：记录句柄供 dispose() 统一清；不在这里 clearTimeout 上一个句柄——
    // 同一回合可能被多处（afterAction / resumeRestoredRoom）重复调度，
    // 冒然清掉在途定时器会丢掉唯一的 AI 行动推进（旧定时器靠回调内
    // currentSeat/phase 校验自然失效，比主动清更安全）。
    room._aiTimer = setTimeout(() => {
      room._aiTimer = null;
      if (!roomAlive(room)) return;
      if (!room.game || room.game.phase !== PHASE.PLAYING) return;
      if (room.status === 'paused') return;
      if (room.game.currentSeat !== seat) return;
      // L1-3：AI 行动走三轴接口（strength×style×engine）。style 取值顺序
      // p.style（lobby 开局写入）→ room.aiStyle → DEFAULT_ROOM_STYLE（房间业务默认），
      // 再经 normalizeStyle 归一，任何**脏值**（null/数字/原型键/怪对象）都回退
      // capabilities.DEFAULT_STYLE=balanced（内核清洗默认，恒等），绝不抛错。
      // 两层兜底刻意不同：没人选过 → 房间默认（业务）；值坏了 → 中立（清洗）。
      // 当前 aggressive/conservative 是空占位 → 传 style 与不传逐字节等价（零行为变化）。
      const style = normalizeStyle(p.style ?? room.aiStyle ?? DEFAULT_ROOM_STYLE);
      const mv = decideWithAxes(sanitizeEngineId(room.engine), room.game, seat, p.aiTier ?? room.aiTier ?? 2, style);
      // v3 回退原因可观测性（2026-12-18 / 2026-12-25）：mv 上的 v3Fallback 标记（若有）
      // 随决策上下文落库，用于回答"玩家是否遇到 AI 熔断/传输/规则回退"。
      // 正常决策无此标记，逐字节等价。
      const v3Fallback = mv && mv.v3Fallback
        ? { kind: mv.v3Fallback, opens: mv.v3FuseOpens ?? null, decideMs: mv.decideMs ?? null,
            sanitizeReject: mv.v3SanitizeReject ?? null }
        : null;
      captureDecision(room, seat, {
        action: mv.action, cards: mv.cards || [],
        info: mv.action === 'play' ? identify(mv.cards, room.game.level) : null,
        suggestion: null, isHuman: false, v3Fallback,
        // v3 L0 后处理标签（yield-finish / yield-bomb / no-lead-bomb / no-overbomb），
        // 仅在 postprocessL0 改判时存在；逐字节保持未改判路径不变。
        v3L0Post: mv?.v3L0Post ?? null,
      });
      const res = play(room.game, seat, mv.cards, mv.action);
      if (res.ok) afterAction(room, res);
    }, 600 + Math.random() * 600);
    return;
  }
  // 真人回合：启用 20 秒托管
  scheduleAITurn(room);
}

// 给指定座位生成建议
export function analyzeFor(game, seat, tier = 3, engineId = DEFAULT_ENGINE) {
  const hand = game.hands[seat];
  const prev = game.lastPlay ? game.lastPlay.info : null;
  // P1-A：默认档 3（原 5）；显式传 tier 仍生效。与真人回合建议同档，口径一致。
  // L1-3 决定：**刻意保留 decideWith（不带 style）**，理由同 suggestFor：analyzeFor 服务的是
  // 真人玩家的「算牌」请求，不是 AI 行棋；房间风格不应改变玩家看到的建议。
  // （若要讨论「建议也受房间风格影响」，属产品决策，见 L1-3 报告「待总控决策」。）
  const suggestion = decideWith(engineId, game, seat, Number(tier) || 3);
  const counts = [0, 1, 2, 3].map((s) => game.hands[s].length);
  // Phase 1 块3：服务端权威枚举「本手可出的所有牌型」，只回该座位本人。
  // 前端据此只读渲染提示/预览，不再自己判 canBeat、不再用中文 label 当主键。
  // 压缩成 {cards:[id], info:{type,label,power,size,bombLevel}}，避免下发整个牌对象。
  const playable = enumeratePlays(hand, game.level, prev).map((p) => ({
    cards: p.cards.map((c) => c.id),
    info: {
      type: p.info.type,
      label: p.info.label,
      power: p.info.power,
      size: p.info.size ?? p.cards.length,
      ...(p.info.bombLevel != null ? { bombLevel: p.info.bombLevel } : {}),
    },
  }));
  return {
    seat,
    handCount: hand.length,
    counts,
    canPlay: suggestion.action === 'play',
    suggestion: suggestion.cards || [],
    suggestionInfo: suggestion.cards ? 'ok' : null,
    isLead: !prev,
    prevInfo: prev,
    playable,
  };
}

// 级牌编码：牌面 2~10 存数字，J/Q/K/A 存 11/12/13/14。
// 原写法 Number(g.level) || 2 会把 J/Q/K/A 全部变成 2，
// 导致打 J/Q/K/A 的对局 level_start 记错、回放时牌型判定全乱。
const LEVEL_NUM = { J: 11, Q: 12, K: 13, A: 14 };
function levelToNum(level) {
  const s = String(level ?? '2').trim().toUpperCase();
  if (LEVEL_NUM[s]) return LEVEL_NUM[s];
  const n = Number(s);
  return Number.isFinite(n) && n >= 2 ? n : 2;
}

/**
 * 逐手决策前上下文采集：在 play() 之前调用，冻结「出牌前局面 + 当时给真人的建议」。
 * 绝不调用任何决策函数；只读取 game 并写入 room._decisionContexts[seq]。
 * key = history.length（即本手 seq），与 recordMatch 写库时的 seq 对齐。
 */
function captureDecision(room, seat, { action, cards, info, suggestion, isHuman, v3Fallback = null, v3L0Post = null, tributeSource = null }) {
  try {
    const g = room.game;
    if (!g) return;
    const seq = g.history?.length ?? 0;
    room._decisionContexts = room._decisionContexts || {};
    room._decisionContexts[seq] = packDecisionContext(snapshotDecisionContext(g, seat, {
      step: seq, action, cards: cards || [], info: info || null,
      suggestion: suggestion || null, isHuman: !!isHuman,
      v3Fallback, v3L0Post, tributeSource,
      meta: {
        roomId: room.id, engine: sanitizeEngineId(room.engine), aiTier: room.aiTier ?? null,
        isAI: !!room.seats?.[seat]?.isAI, userId: room.seats?.[seat]?.userId ?? null,
      },
    }));
  } catch (e) {
    console.error('[captureDecision error]', e.message);
  }
}

/**
 * 开局即落一条「进行中」记录（ended_at 为 null）。
 * 这样即使服务中途重启/崩溃，这局也会留在战绩里，不会凭空消失。
 * 局终由 recordMatch(room) 更新同一行。返回 matchId（失败返回 null）。
 */
export function recordMatchStart(room) {
  const g = room.game;
  if (!g) return null;
  const N = (v) => (v === undefined || v === null ? null : v);
  try {
    // 整场（从 2 打到过 A）的场次 id：一局第一次开局时创建，之后同一场沿用。
    // 场次是「回溯/累计分」的归属：/api/sessions 按它把每一局的明细聚成一场。
    if (!room.sessionId) {
      const sess = db.prepare(
        'INSERT INTO match_sessions (game, room_id, started_at, ended_at, passed, final_scores, players) VALUES (?,?,?,NULL,0,NULL,?)'
      ).run('guandan', N(room.id), N(g.startedAt || new Date().toISOString()),
        JSON.stringify(room.seats.map((p, i) => (p ? { seat: i, userId: p.userId ?? null, name: p.name || '未知' } : null)).filter(Boolean)));
      room.sessionId = Number(sess.lastInsertRowid);
    }
    const info = db.prepare(
      'INSERT INTO matches (game, room_id, started_at, ended_at, seed, level_start, round_no, tribute, result, session_id) VALUES (?,?,?,NULL,?,?,?,?,NULL,?)'
    ).run('guandan', N(room.id), N(g.startedAt || new Date().toISOString()), N(g.seed),
      N(levelToNum(g.level)), N(room.roundNo ?? 0), N(JSON.stringify(g.tributeLog || [])), N(room.sessionId));
    const matchId = Number(info.lastInsertRowid);
    room.matchId = matchId;
    // 座位信息开局就写（结束时名次才可知，先留空）
    const insPlayer = db.prepare(
      'INSERT INTO match_players (match_id, seat, user_id, ai_style, ai_tier, display_name, is_winner, finish_rank) VALUES (?,?,?,?,?,?,?,NULL)'
    );
    for (let seatIdx = 0; seatIdx < room.seats.length; seatIdx++) {
      const p = room.seats[seatIdx];
      if (!p || p.isAI) continue; // 只记真人，AI 结束时可从快照补或不记
      insPlayer.run(matchId, seatIdx, N(p.userId), N(p.style), N(p.aiTier), N(p.name) || '未知', 0);
    }
    return matchId;
  } catch (e) {
    console.error('[recordMatchStart error]', e.message);
    return null;
  }
}

export function recordMatch(room) {
  const g = room.game;
  // node:sqlite 不接受 undefined，统一转 null
  const N = (v) => (v === undefined || v === null ? null : v);
  const endedAt = new Date().toISOString();

  let matchId = room.matchId;
  if (matchId) {
    // 幂等：已经结算过的局不再重复更新（避免排行榜重复计分）
    const cur = db.prepare('SELECT ended_at FROM matches WHERE id=?').get(matchId);
    if (cur && cur.ended_at) return;
    // 开局已落记录：更新结局（ended_at 由 null 变为时间，即「已完成」标记）
    db.prepare(
      'UPDATE matches SET ended_at=?, tribute=?, result=? WHERE id=?'
    ).run(endedAt, N(JSON.stringify(g.tributeLog || g.tribute || [])), JSON.stringify(g.result || {}), matchId);
    // 清掉开局写的占位玩家，按最终结果重写（含 AI 与名次）
    db.prepare('DELETE FROM match_players WHERE match_id=?').run(matchId);
    db.prepare('DELETE FROM match_actions WHERE match_id=?').run(matchId);
  } else {
    // 兜底路径（理论上不会走到）：保持旧行为一次写全
    const info = db.prepare(
      'INSERT INTO matches (game, room_id, started_at, ended_at, seed, level_start, round_no, tribute, result) VALUES (?,?,?,?,?,?,?,?,?)'
    ).run('guandan', N(room.id), N(g.startedAt), endedAt, N(g.seed), N(levelToNum(g.level)),
      N(room.roundNo ?? 0), N(JSON.stringify(g.tributeLog || g.tribute || [])), JSON.stringify(g.result || {}));
    matchId = Number(info.lastInsertRowid);
    room.matchId = matchId;
  }
  const g2 = g;

  const insPlayer = db.prepare(
    'INSERT INTO match_players (match_id, seat, user_id, ai_style, ai_tier, display_name, is_winner, finish_rank) VALUES (?,?,?,?,?,?,?,?)'
  );
  const humanEntries = [];   // 3C-1b：酒令分结算只针对真人
  for (let seatIdx = 0; seatIdx < room.seats.length; seatIdx++) {
    const p = room.seats[seatIdx];
    if (!p) continue;
    const rank = g.finishRank[seatIdx] ?? null;
    insPlayer.run(matchId, seatIdx, N(p.userId), N(p.style), N(p.aiTier), N(p.name) || '未知', rank === 1 ? 1 : 0, N(rank));
    if (p.userId && rank) humanEntries.push({ userId: p.userId, rank: Number(rank) });
  }
  recordActivity('match_finish', {
    actorId: null,
    actorType: 'system',
    targetType: 'match',
    targetId: String(matchId),
    detail: { roomId: room.id, roundNo: room.roundNo, finishedAt: endedAt, humanCount: humanEntries.length },
  });
  // 3C-1b：酒令分押注结算（幂等：recordMatch 开头已对已结算局短路，这里不会重复扣）
  if (humanEntries.length) {
    try {
      room.jiulingSettle = settleJiuling(humanEntries);
      recordActivity('jiuling_settle', {
        actorType: 'system',
        actorId: null,
        detail: { players: humanEntries.length },
      });
    } catch (e) {
      console.error('[settleJiuling error]', e.message);
    }
  }
  const insAction = db.prepare(
    'INSERT INTO match_actions (match_id, seq, seat, action, payload, decision_context) VALUES (?,?,?,?,?,?)'
  );
  let seq = 0;
  g.history.forEach((h) => {
    const hseq = N(h.seq ?? seq++);
    // 逐手决策前上下文：与 history.seq 对齐；老局/无采集的路径为 null。
    const ctx = room._decisionContexts?.[hseq] ?? null;
    insAction.run(
      matchId,
      hseq,
      N(h.seat),
      N(h.action) || 'unknown',
      JSON.stringify({
        cards: h.cards?.map((c) => c.id) || null,
        info: h.info || null,
        // 进贡/还贡需要 from/to 才能回放换牌
        from: h.from ?? null,
        to: h.to ?? null,
        seats: h.seats ?? null,
      }),
      ctx ? JSON.stringify(ctx) : null
    );
  });

  // 更新排行榜（只统计真人）
  const deltas = scoreDeltas(g);
  const upsert = db.prepare(`
    INSERT INTO rankings (game, user_id, wins, losses, score, updated_at)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(game, user_id) DO UPDATE SET
      wins = wins + excluded.wins,
      losses = losses + excluded.losses,
      score = score + excluded.score,
      updated_at = datetime('now')
  `);
  for (let seatIdx = 0; seatIdx < room.seats.length; seatIdx++) {
    const p = room.seats[seatIdx];
    if (!p || !p.userId) continue; // 跳过 AI 和无主座位
    const isWin = deltas[seatIdx] > 0;
    const delta = deltas[seatIdx] ?? 0;
    upsert.run('guandan', p.userId, isWin ? 1 : 0, isWin ? 0 : 1, delta);
  }

  // 整场（场次）结算：只在这一场打完（过 A 通关）时把 final_scores 落库。
  // 没打完的场次保持 ended_at=NULL，之后续场继续累加到同一行。
  let sessionEnded = false;
  if (room.sessionId && room.passed) {
    try {
      db.prepare(
        'UPDATE match_sessions SET ended_at=?, passed=1, final_scores=? WHERE id=?'
      ).run(endedAt, JSON.stringify(room.matchScores || []), room.sessionId);
      sessionEnded = true;
    } catch (e) {
      console.error('[recordMatch session update error]', e.message);
    }
  }
  if (sessionEnded || g?.result?.passed) {
    recordActivity('session_pass', {
      actorType: 'system',
      actorId: null,
      targetType: 'session',
      targetId: room.sessionId ? String(room.sessionId) : null,
      detail: { roomId: room.id, sessionId: room.sessionId ?? null },
    });
  }
}

// ws.user 是连接那一刻的快照：改过昵称/头像但没重连时会过期，
// 进房、入座这类要「写进房间」的动作一律现查一次库。
function freshProfile(userId) {
  try {
    const row = db.prepare('SELECT nickname, avatar FROM users WHERE id = ?').get(userId);
    if (row) return { nickname: row.nickname, avatar: avatarChar(row.avatar) };
  } catch (e) {
    console.error('[ws] 读取用户资料失败', e.message);
  }
  return null;
}

// 房间状态每变一次就落库：只存封盘房的话，正在打的局一重启就没了。
// 出牌、过牌、AI 走牌、开局、下一局、封盘、恢复都过这个口。
function saveRoom(room) {
  // E：只有仍在 lobby 里的房间才允许落库；回收后的在途回调不能复活它。
  if (!roomAlive(room)) return;
  try {
    room.persist();
  } catch (e) {
    console.error('[persist] 房间落库失败', e.message);
  }
}

// 给房间列表补「参观」标记。所有下发 rooms 的路径都必须过这里，
// 否则首屏（连上 ws 的那一条 rooms）会漏掉字段，按钮仍是灰的「对局中」。
function decorateRooms(userId) {
  return lobby.list(userId).map((r) => ({
    ...r,
    watchable: r.status === 'playing' && r.humans > 0 && !r.mine,
  }));
}

function broadcastRoomList() {
  // 「我是否参与」是每人不同的视图，必须按 userId 分别生成
  for (const [uid, set] of userSockets.entries()) {
    const rooms = decorateRooms(uid);
    for (const ws of set) send(ws, { type: 'rooms', rooms });
  }
}

export { lobby };

/**
 * server.js 的 sweep 回收房间后调用：清掉对应参观者并通知回大厅。
 * 只对「已不在 lobby 里的房间」下手，避免误伤刚重建的同号房间。
 */
export function cleanupSweptRooms() {
  for (const roomId of [...roomWatchers.keys()]) {
    if (!lobby.get(roomId)) endWatchers(roomId, 'swept');
  }
}

/**
 * 服务重启后恢复房间时调用：重排 AI 调度。
 * 否则恢复出来的房间若轮到一个 AI 出牌，没有任何定时器踢它 → 对局永久卡住。
 * （2026-12-03 实测事故根因）
 */
export function resumeRestoredRoom(room) {
  if (!room || !room.game) return;
  if (room.status === 'paused') return;              // 封盘中不推进，等房主恢复
  if (room.game.phase === PHASE.TRIBUTE) {
    scheduleTributeAI(room);
    return;
  }
  if (room.game.phase === PHASE.PLAYING) {
    scheduleAI(room);
  }
}
