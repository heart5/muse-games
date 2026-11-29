// WebSocket 实时对战
import { WebSocketServer } from 'ws';
import { verifyToken } from './auth.js';
import { Lobby } from './lobby.js';
import { avatarChar } from './account.js';
import { play, PHASE, submitTribute, aiTributeCard } from '../games/guandan/game.js';
import { decide } from '../games/guandan/ai.js';
import db from './db.js';

const lobby = new Lobby();
// userId -> Set(ws)
const userSockets = new Map();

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
    send(ws, { type: 'rooms', rooms: lobby.list(userId) });

    ws.on('message', (raw) => {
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
      if (set) {
        set.delete(ws);
        if (set.size === 0) userSockets.delete(userId);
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
  }, 25000);
  wss.on('close', () => clearInterval(interval));

  return wss;
}

function send(ws, obj) {
  if (ws.readyState === 1) ws.send(JSON.stringify(obj));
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
}

// 任何来自客户端的房间里动作都算活跃
function touchRoom(room) {
  if (room && typeof room.touch === 'function') room.touch();
}

function sendRoom(room, userId) {
  const set = userSockets.get(userId);
  if (!set) return;
  const state = room.publicState(userId);
  for (const ws of set) send(ws, { type: 'room', room: state });
}

function handleMessage(ws, msg) {
  const { type } = msg;
  try {
    switch (type) {
      case 'ping':
        send(ws, { type: 'pong' });
        break;

      case 'list_rooms':
        send(ws, { type: 'rooms', rooms: lobby.list(ws.userId) });
        break;

      case 'create_room': {
        const room = lobby.create({ host: ws.user, level: msg.level || '2', aiTier: msg.aiTier });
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
        break;
      }

      case 'join_room': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });

        // 已在座：不管等待中/进行中/已封盘，都直接回到自己的座位。
        // 以前只处理 playing 和 paused，等待中的满员房（1 真人 + 3 AI）会被
        // 当成抢座而报「没有空位」，导致自己进不去自己的房间。
        const mySeat = room.seatOf(ws.userId);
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
        break;
      }

      case 'dissolve_room': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        const chk = room.dissolve(ws.userId, 'host');
        if (!chk.ok) return send(ws, { type: 'error', message: chk.error });
        broadcast(room, { type: 'room_dissolved', roomId: room.id });
        lobby.remove(room.id);
        broadcastRoomList();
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
        } else {
          broadcast(room, { type: 'room_update' }, others);
        }
        broadcastRoomList();
        break;
      }

      case 'start_game': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        if (!room.seatOf(ws.userId) || room.seatOf(ws.userId) !== 0) {
          // 非房主也可开始（简化）
        }
        const res = room.start(msg.seed);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        saveRoom(room);
        broadcast(room, { type: 'game_started' });
        broadcastRoomList();
        scheduleAI(room);
        scheduleTributeAI(room);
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
        return;
      }
      case 'restart_match': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        if (room.seatOf(ws.userId) < 0) {
          return send(ws, { type: 'error', message: '你不在这个房间' });
        }
        const res = room.restartMatch(msg.seed);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        saveRoom(room);
        broadcast(room, { type: 'game_started' });
        broadcastRoomList();
        scheduleAI(room);
        scheduleTributeAI(room);
        break;
      }

      case 'next_game': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room) return send(ws, { type: 'error', message: '房间不存在' });
        if (room.seatOf(ws.userId) < 0) {
          return send(ws, { type: 'error', message: '你不在这个房间' });
        }
        const res = room.nextRound(msg.seed);
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        saveRoom(room);
        broadcast(room, { type: 'game_started' });
        broadcastRoomList();
        scheduleAI(room);
        scheduleTributeAI(room);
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
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room || !room.game) return;
        if (room.status === 'paused') return send(ws, { type: 'error', message: '牌局已封盘，先恢复再出牌' });
        const seat = room.seatOf(ws.userId);
        if (seat < 0) return send(ws, { type: 'error', message: '你不在桌上' });
        const res = play(room.game, seat, msg.cards, 'play');
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        afterAction(room, res);
        break;
      }

      case 'pass': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room || !room.game) return;
        if (room.status === 'paused') return;
        const seat = room.seatOf(ws.userId);
        if (seat < 0) return;
        const res = play(room.game, seat, null, 'pass');
        if (!res.ok) return send(ws, { type: 'error', message: res.error });
        afterAction(room, res);
        break;
      }

      case 'analysis': {
        const room = lobby.get(msg.roomId);
        touchRoom(room);
        if (!room || !room.game) return;
        const seat = room.seatOf(ws.userId);
        if (seat < 0) return;
        // 只在本人回合提供建议，避免替别人算牌
        if (room.game.currentSeat !== seat) {
          return send(ws, { type: 'error', message: '只能在你自己的回合分析' });
        }
        if (room.game.phase !== PHASE.PLAYING) {
          return send(ws, { type: 'error', message: '牌局未在进行中' });
        }
        send(ws, { type: 'analysis', data: analyzeFor(room.game, seat, msg.tier || 5) });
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
    if (!room.game || room.game.phase !== PHASE.TRIBUTE) return;
    if (room.status === 'paused') return;
    if (!room.game.tributeTask || room.game.tributeTask.from !== seat) return;
    const card = aiTributeCard(room.game, seat);
    if (!card) return;
    const res = submitTribute(room.game, seat, card.id);
    if (res.ok) afterTribute(room, res);
  }, delay);
  room._tributeTimer.unref?.();
}

function afterAction(room, res) {
  saveRoom(room);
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
    return;
  }
  broadcast(room, { type: 'action_done' });
  scheduleAI(room);
}

// AI 自动行动
function scheduleAI(room) {
  if (!room.game || room.game.phase !== PHASE.PLAYING) return;
  if (room.status === 'paused') return;   // 封盘中，AI 不动
  const g = room.game;
  const seat = g.currentSeat;
  const p = room.seats[seat];
  if (!p || !p.isAI) return;
  setTimeout(() => {
    if (!room.game || room.game.phase !== PHASE.PLAYING) return;
    if (room.status === 'paused') return;   // 等待期间被封盘，放弃这次出牌
    if (room.game.currentSeat !== seat) return;
    const mv = decide(room.game, seat, p.aiTier ?? room.aiTier ?? 2);
    const res = play(room.game, seat, mv.cards, mv.action);
    if (res.ok) {
      afterAction(room, res);
    }
  }, 600 + Math.random() * 600);
}

// 给指定座位生成建议
export function analyzeFor(game, seat, tier = 5) {
  const hand = game.hands[seat];
  const prev = game.lastPlay ? game.lastPlay.info : null;
  // 建议始终用最高档计算，给玩家最好的参考
  const suggestion = decide(game, seat, Number(tier) || 5);
  const counts = [0, 1, 2, 3].map((s) => game.hands[s].length);
  return {
    seat,
    handCount: hand.length,
    counts,
    canPlay: suggestion.action === 'play',
    suggestion: suggestion.cards || [],
    suggestionInfo: suggestion.cards ? 'ok' : null,
    isLead: !prev,
    prevInfo: prev,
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

export function recordMatch(room) {
  const g = room.game;
  // node:sqlite 不接受 undefined，统一转 null
  const N = (v) => (v === undefined || v === null ? null : v);

  const info = db.prepare(
    'INSERT INTO matches (game, room_id, started_at, seed, level_start, round_no, tribute, result) VALUES (?,?,?,?,?,?,?,?)'
  ).run('guandan', N(room.id), N(g.startedAt), N(g.seed), N(levelToNum(g.level)),
    N(room.roundNo ?? 0), N(JSON.stringify(g.tributeLog || g.tribute || [])), JSON.stringify(g.result || {}));
  const matchId = info.lastInsertRowid;

  const insPlayer = db.prepare(
    'INSERT INTO match_players (match_id, seat, user_id, ai_style, ai_tier, display_name, is_winner, finish_rank) VALUES (?,?,?,?,?,?,?,?)'
  );
  for (let seatIdx = 0; seatIdx < room.seats.length; seatIdx++) {
    const p = room.seats[seatIdx];
    if (!p) continue;
    const rank = g.finishRank[seatIdx] ?? null;
    insPlayer.run(matchId, seatIdx, N(p.userId), N(p.style), N(p.aiTier), N(p.name) || '未知', rank === 1 ? 1 : 0, N(rank));
  }
  const insAction = db.prepare(
    'INSERT INTO match_actions (match_id, seq, seat, action, payload) VALUES (?,?,?,?,?)'
  );
  let seq = 0;
  g.history.forEach((h) => {
    insAction.run(
      matchId,
      N(h.seq ?? seq++),
      N(h.seat),
      N(h.action) || 'unknown',
      JSON.stringify({
        cards: h.cards?.map((c) => c.id) || null,
        info: h.info || null,
        // 进贡/还贡需要 from/to 才能回放换牌
        from: h.from ?? null,
        to: h.to ?? null,
        seats: h.seats ?? null,
      })
    );
  });

  // 更新排行榜（只统计真人）
  const firstSeat = g.result?.winnerSeat;
  const partnerSeat = firstSeat !== undefined ? (firstSeat + 2) % 4 : null;
  const winners = [firstSeat, partnerSeat].filter((s) => s !== null && s !== undefined);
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
    const isWin = winners.includes(seatIdx);
    let delta = 0;
    if (seatIdx === firstSeat) delta = 3;
    else if (isWin) delta = 2;
    else if (g.finishRank[seatIdx] === 2) delta = -1;
    else delta = -2;
    upsert.run('guandan', p.userId, isWin ? 1 : 0, isWin ? 0 : 1, delta);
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
  if (!room) return;
  try {
    room.persist();
  } catch (e) {
    console.error('[persist] 房间落库失败', e.message);
  }
}

function broadcastRoomList() {
  // 「我是否参与」是每人不同的视图，必须按 userId 分别生成
  for (const [uid, set] of userSockets.entries()) {
    const rooms = lobby.list(uid);
    for (const ws of set) send(ws, { type: 'rooms', rooms });
  }
}

export { lobby };
