// 封盘：暂停中的对局持久化
//
// 设计要点：
//   1. 封盘要把「整个房间」存下来，不只是这一局 —— 因为一局只是「一场」里的一环，
//      两队级数、已打局数、上一局结果（进贡依据）都不能丢，否则恢复后级数会归零。
//   2. 游戏对象里 responders 是 Set，JSON 存不了，必须显式转换。
//   3. 存的是快照而非事件流：恢复时直接替换，逻辑简单、不怕中间状态。

import { PHASE } from '../games/guandan/index.js';
import { DEFAULT_ROOM_STYLE, sanitizeEngineId } from './lobby.js';   // 房间业务默认（≠ 内核清洗默认 balanced）

const SNAPSHOT_VERSION = 1;

// Set → Array，其余原样
function serGame(g) {
  if (!g) return null;
  return {
    ...g,
    responders: [...(g.responders || [])],
  };
}

function deserGame(raw) {
  if (!raw) return null;
  return {
    ...raw,
    responders: new Set(raw.responders || []),
  };
}

// 房间 → 可存 JSON 的对象
export function snapshotRoom(room) {
  return {
    v: SNAPSHOT_VERSION,
    id: room.id,
    hostId: room.hostId,
    level: room.level,
    levelBefore: room.levelBefore ?? null,
    aiTier: room.aiTier,
    engine: sanitizeEngineId(room.engine),
    // L1-3：风格与托管风格开关必须随封盘一起存。此前快照没有这两个字段，
    // 恢复后 aiStyle 变 undefined → 座位 p.style 为 null 时静默落到内核清洗默认 balanced，
    // 开启过 aiStyleOnTimeout 的房间也会静默丢开关。旧快照缺字段时按默认值兜底。
    aiStyle: room.aiStyle ?? DEFAULT_ROOM_STYLE,
    aiStyleOnTimeout: !!room.aiStyleOnTimeout,
    matchId: room.matchId ?? null,   // 进行中对局的数据库行，恢复后继续更新同一行
    teamLevels: room.teamLevels,
    roundNo: room.roundNo,
    matchScores: room.matchScores ?? [0, 0, 0, 0],
    sessionId: room.sessionId ?? null,   // 所属「一场」的 id，恢复后继续用同一场
    lastResult: room.lastResult ?? null,
    lastWinTeam: room.lastWinTeam ?? null,
    passed: !!room.passed,
    seats: room.seats.map((s) =>
      s
        ? {
            userId: s.userId ?? null,
            name: s.name,
            avatar: s.avatar ?? null,
            isAI: !!s.isAI,
            style: s.style ?? null,
            aiTier: s.aiTier ?? null,
          }
        : null
    ),
    status: room.status,
    createdAt: room.createdAt,
    pausedAt: room.pausedAt ?? null,
    pausedBy: room.pausedBy ?? null,
    pausedFrom: room.pausedFrom ?? null,
    game: serGame(room.game),
  };
}

// 从快照还原出一个 Room 实例（不经过构造函数，避免重新生成 id）
export function restoreRoom(snap, RoomClass) {
  const room = Object.create(RoomClass.prototype);
  room.id = snap.id;
  room.hostId = snap.hostId;
  room.level = snap.level;
  room.levelBefore = snap.levelBefore ?? undefined;
  room.aiTier = snap.aiTier ?? 4;
  room.engine = sanitizeEngineId(snap.engine);
  room.aiStyle = snap.aiStyle ?? DEFAULT_ROOM_STYLE;   // 旧快照没有该字段 → 与构造器默认一致
  room.aiStyleOnTimeout = !!snap.aiStyleOnTimeout;      // 旧快照没有 → 关（零行为变化）
  room.matchId = snap.matchId ?? null;
  room.teamLevels = snap.teamLevels || [snap.level, snap.level];
  room.roundNo = snap.roundNo || 0;
  room.matchScores = snap.matchScores || [0, 0, 0, 0];   // 旧快照没有 → 0 起步
  room.sessionId = snap.sessionId ?? null;
  room.lastResult = snap.lastResult ?? null;
  room.lastWinTeam = snap.lastWinTeam ?? null;
  room.passed = !!snap.passed;
  room.seats = (snap.seats || [null, null, null, null]).map((s) =>
    s
      ? {
          userId: s.userId ?? null,
          name: s.name,
          avatar: s.avatar ?? null,
          isAI: !!s.isAI,
          style: s.style ?? null,
          aiTier: s.aiTier ?? null,
          connected: !s.isAI ? false : true, // 真人恢复后靠重连标记
        }
      : null
  );
  room.game = deserGame(snap.game);
  room.status = snap.status === 'paused' ? 'paused' : snap.status || 'waiting';
  room.createdAt = snap.createdAt || Date.now();
  room.lastActiveAt = Date.now();   // 恢复即视为活跃，避免刚恢复就被回收
  room.pausedAt = snap.pausedAt ?? null;
  room.pausedBy = snap.pausedBy ?? null;
  room.pausedFrom = snap.pausedFrom ?? 'playing';   // 老快照没有此字段，按局中处理
  room.timer = null;
  room._turnTimer = null;
  room._turnLockTimer = null;
  room._turnIdleTimer = null;
  room._aiTimer = null;
  room._tributeTimer = null;
  room.disposed = false;
  room.turnDeadline = null;
  room.turnSuggestion = null;
  room.agentLog = [];

  // 校验快照完整性：缺牌或不认识的阶段就拒绝恢复，避免带病开局
  const problem = validateRoom(room);
  if (problem) return { room: null, error: problem };
  return { room, error: null };
}

function validateRoom(room) {
  const g = room.game;
  if (!g) return null; // 还没开局也能封盘
  if (!Array.isArray(g.hands) || g.hands.length !== 4) return '手牌数据不完整';
  const total = g.hands.reduce((a, h) => a + (Array.isArray(h) ? h.length : -999), 0);
  if (total < 0 || total > 108) return '手牌数量异常';
  if (!Object.values(PHASE).includes(g.phase)) return '对局阶段无效';
  if (typeof g.currentSeat !== 'number' || g.currentSeat < 0 || g.currentSeat > 3) return '当前座位无效';
  return null;
}

export { PHASE };
