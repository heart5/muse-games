// 大厅与房间管理
import { createGame, play, PHASE, listEngines } from '../games/guandan/index.js';
import { DEFAULT_ENGINE } from '../games/guandan/engines/index.js';
import db from './db.js';
import { snapshotRoom, restoreRoom } from './suspend.js';
import { scoreDeltas } from '../games/guandan/scoring.js';
import { recordActivity } from './activity.js';

// ── 房间默认风格（业务默认值）────────────────────────────────────────
// DEFAULT_ROOM_STYLE = 「用户没选过风格时，房间用哪个风格」——这是一个**业务选择**，
// 沿用历史默认 aggressive（进攻性强），不是数据结论。
//
// 必须与 games/guandan/capabilities.js 的 DEFAULT_STYLE（= 'balanced'）刻意不同，两者不可合并：
//   · capabilities.DEFAULT_STYLE 是**清洗默认值**：脏值/未知值的回退目标 + 恒等映射的锚点，
//     必须中立（空覆盖集）。L1-3 保证「任何脏值 → 覆盖集为空 → 等价中立」。
//   · DEFAULT_ROOM_STYLE 只管「没人选过」这一种情形，语言上永远是一个合法风格 id。
// 若把内核 DEFAULT_STYLE 改成 aggressive，L1-4 填值后一个客户端脏数据就会让 AI 悄悄变激进，
// 击穿 L1-3 的「脏值一律失效」保证。所以**不要互相引用、不要 import 内核常量来覆盖它**，
// 也不要在 platform/ 下再写裸 'aggressive' / 'balanced' 字面量（tools/check_platform_style.mjs J 组防回流）。
export const DEFAULT_ROOM_STYLE = 'aggressive';

// ── 贵酱令核心四款产品：元 / 亨 / 利 / 贞 ────────────────────────────
// 这四款是唯一对外呈现的产品系列（「乾卦四德」：元亨利贞）。
// 品牌呈现红线：习令龙系列（天窖龙 / 天窖喜 / 天窖令）已不运营，
// 禁止在任何 UI、文案、房间名中引入此三款产品。
// 派生式命名：按房间编号取模，零存储、零前端传参，且与撞号重算逻辑天然一致。
export const JJ_SKUS = ['贵酱令·元', '贵酱令·亨', '贵酱令·利', '贵酱令·贞'];
export const skuOfRoom = (id) => JJ_SKUS[Number(String(id).replace('room_', '')) % 4] || JJ_SKUS[0];
// 白名单 = 合法风格 id 清单（与内核 STYLE_IDS 同集），不是默认值；默认值见上方的 DEFAULT_ROOM_STYLE。
const AI_STYLES = ['aggressive', 'conservative', 'balanced'];
// 五档 AI，名称按档位分组
const AI_TIER_NAMES = {
  1: ['愣头青', '初生牛犊', '新丁'],
  2: ['按部就班', '照本宣科', '寻常手'],
  3: ['有板有眼', '渐入佳境', '老练人'],
  4: ['算无遗策', '明察秋毫', '老江湖'],
  5: ['一代宗师', '独孤求败', '神机妙算'],
};
const AI_NAMES = {
  aggressive: ['猛张飞', '急先锋', '锋刃'],
  conservative: ['老谋深算', '稳如泰山', '守拙'],
  balanced: ['中流砥柱', '权衡', '不动如山'],
};

// 掼蛋级数序列
export const LEVEL_SEQ = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];

// 合法 AI 引擎 id 白名单（与 games/guandan/engines 注册表同源，此处缓存一次避免每房间重复 listEngines）
const VALID_ENGINE_IDS = new Set(listEngines().map((e) => e.id));
// 引擎 id 校验：非法/未知 id 回退 DEFAULT_ENGINE（安全兜底，不抛错；客户端应通过 get_engines 拿合法列表）
// 仅自检钩子：让 check_platform_style.mjs 的探针引擎通过白名单（生产不调用）。
export function __allowEngineIdForSelfCheck(id) { VALID_ENGINE_IDS.add(id); }
export function sanitizeEngineId(id) {
  return typeof id === 'string' && VALID_ENGINE_IDS.has(id) ? id : DEFAULT_ENGINE;
}
export function levelIndex(lv) {
  const i = LEVEL_SEQ.indexOf(String(lv));
  return i < 0 ? 0 : i;
}
export function advanceLevel(lv, n) {
  const i = Math.min(levelIndex(lv) + (n || 1), LEVEL_SEQ.length - 1);
  return LEVEL_SEQ[i];
}

// 房间编号：进程内自增。**重启后会归 1，必须避开库里已存在的房间号**，
// 否则新建房间会与 loadSuspended() 恢复出来的封盘房间撞同一个 id：
// this.rooms.set(sameId, newRoom) 覆盖旧房间，前端 currentRoomId 又只有一个，
// 表现为「新建房间后画面里混着上一局封盘的牌」（2026-12-07 用户实测上报）。
let roomSeq = 1;

/**
 * 把 roomSeq 抬到「不小于给定下界」，保证后续分配不撞已有房间号。
 * @param {number} n 已知最大编号；非法值忽略。
 */
export function bumpRoomSeq(n) {
  const v = Number(n);
  if (Number.isFinite(v) && v >= roomSeq) roomSeq = Math.floor(v) + 1;
}

// 从历史对局与封盘记录里找出已用过的最大房间编号。
// 历史 matches 表可能被清空，所以也要看 suspended_rooms（封盘记录才是不撞车的关键）。
function maxUsedRoomSeq() {
  let max = 0;
  const scan = (sql) => {
    try {
      for (const row of db.prepare(sql).all()) {
        const m = /^room_(\d+)$/.exec(String(row.id || ''));
        if (m) max = Math.max(max, Number(m[1]));
      }
    } catch { /* 表不存在或查询失败：忽略，不影响启动 */ }
  };
  scan('SELECT DISTINCT room_id AS id FROM matches');
  scan('SELECT id FROM suspended_rooms');
  return max;
}

export class Room {
  constructor({ host, level = '2', aiTier = 4, aiEngine = 'v3', aiStyle = DEFAULT_ROOM_STYLE, aiStyleOnTimeout = false }) {
    this.id = `room_${roomSeq++}`;
    this.hostId = host.id;
    this.level = level;            // 本局（一局）打的级数
    this.aiTier = Math.max(1, Math.min(5, Number(aiTier) || 4));
    this.engine = sanitizeEngineId(aiEngine); // AI 引擎 id（默认 v3，与 registry DEFAULT_ENGINE 同源；非法 id 回退 DEFAULT_ENGINE 安全兜底）
    this.aiStyle = AI_STYLES.includes(aiStyle) ? aiStyle : DEFAULT_ROOM_STYLE; // AI 风格偏好（展示/命名，强度由档位决定）
    // L1-3（C 方案）：托管时是否按房间风格出牌。默认关。
    // 关：真人回合建议 + 托管都用中立 tier5（decideWith）；
    // 开：建议仍中立，只有「玩家 20 秒未操作、服务端代出」那一手改用 decideWithAxes(..., aiStyle)。
    this.aiStyleOnTimeout = !!aiStyleOnTimeout;
    this.teamLevels = [level, level]; // 两队级数：0=东/西(偶数位) 1=南/北(奇数位)
    this.roundNo = 0;              // 本场已打局数（一场 = 从 2 打到过 A）
    this.matchScores = [0, 0, 0, 0]; // 本场每人累计分（按座位；整场累加，restartMatch 清零）
    this.sessionId = null;         // 所属「一场」的 id（match_sessions）
    this.lastResult = null;        // 上局结果，用于进贡
    this.lastWinTeam = null;
    this.passed = false;           // 是否已通关
    this.seats = [null, null, null, null];
    this.game = null;
    this.status = 'waiting'; // waiting | playing | finished | paused
    this.pausedAt = null;    // 封盘时间
    this.pausedBy = null;    // 封盘人昵称
    this.pausedFrom = null;  // 封盘前是什么状态：playing（局中）| finished（局间）
    this.createdAt = Date.now();
    this.lastActiveAt = Date.now();  // 最后一次有人操作，用于回收判定
    this.timer = null;
    this._turnTimer = null;
    this._turnLockTimer = null;
    this._turnIdleTimer = null;
    this._aiTimer = null;            // AI 行动 setTimeout（ws.js 调度，dispose 统一清）
    this._tributeTimer = null;       // 进贡阶段托管定时器（ws.js 调度）
    this.disposed = false;           // 房间已被回收/解散：禁止任何定时器回调复活它
    this.turnDeadline = null;
    this.turnSuggestion = null;
    this.agentLog = [];
  }

  /**
   * 统一销毁房间：一次性清掉本房间持有的所有定时器，并标记 disposed。
   * 外部（Lobby.remove / ws 层）只调这一个方法，不再各自 clearTimeout。
   * 这是 E 的防线：房间解散/回收后，已在途的 23s 托管回调如果还活着，
   * 会把已经从内存删掉的房间重新写回 suspended_rooms，重启后「复活」。
   * 注意：不清 game/seats 等业务字段——dispose 后房间对象可能被在途闭包引用，
   * 各定时器回调入口以 room.disposed 二次校验（ws.js 的 roomAlive），就地返回。
   */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const k of ['timer', '_turnTimer', '_turnLockTimer', '_turnIdleTimer', '_aiTimer', '_tributeTimer']) {
      clearTimeout(this[k]);
      this[k] = null;
    }
    this.turnDeadline = null;
    this.turnSuggestion = null;
  }

  // 有人在动就刷新活跃时间，回收判定靠它
  touch() {
    this.lastActiveAt = Date.now();
  }

  // 解散房间：房主主动关掉，或系统回收时调用
  dissolve(userId, reason = 'host') {
    if (reason === 'host') {
      if (userId !== this.hostId) return { ok: false, error: '只有房主可以解散房间' };
      if (this.status === 'playing') {
        return { ok: false, error: '对局进行中不能解散，可以先封盘' };
      }
    }
    return { ok: true };
  }

  // 有没有真人在座
  humanCount() {
    return this.seats.filter((s) => s && !s.isAI).length;
  }

  seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId);
  }

  sit(userId, name, seat, avatar) {
    if (this.status === 'playing') return { ok: false, error: '牌局进行中' };
    // G：seat 必须是整数（0..3）。2.5 这类非整数会给 seats 写入自有非索引键，
    // seatOf 反而返回 -1，房间状态与座位表永久不一致。换座路径在 ws.js:336
    // 已用 Number.isInteger 校验，这里把同一条防线收敛到 Room 本体，堵住新进房路径。
    if (seat !== undefined && seat !== null && !Number.isInteger(seat)) {
      return { ok: false, error: '座位号无效' };
    }
    const current = this.seatOf(userId);
    // 没指定座位：已在座就留在原位（重进房间不该被当成抢座），否则找第一个空位
    const target = seat ?? (current >= 0 ? current : this.seats.findIndex((s) => s === null));
    if (target < 0 || target > 3) return { ok: false, error: '房间已满（4 人）' };
    if (this.seats[target] && target !== current) return { ok: false, error: '座位已被占' };

    // 已在座且选的是同一座位：只刷新昵称与头像（可能刚改过）
    if (current === target) {
      const seatObj = this.seats[target];
      if (seatObj) {
        seatObj.name = name || seatObj.name;
        seatObj.avatar = avatar || seatObj.avatar || null;
      }
      return { ok: true, seat: target };
    }

    // 换座：先腾出原座位。本场累计分是「按座位」存的，人换了座位就得跟着走，
    // 否则新坐下的人会显示前任的累计分。
    if (current >= 0) this.seats[current] = null;
    if (current >= 0 && Array.isArray(this.matchScores)) {
      this.matchScores[target] = this.matchScores[current];
      this.matchScores[current] = 0;
    } else if (Array.isArray(this.matchScores)) {
      this.matchScores[target] = 0;   // 新坐下的人从 0 起算
    }

    // 若目标座位上只有 AI，把 AI 赶走
    this.seats[target] = { userId, name, avatar: avatar || null, isAI: false, connected: true };
    return { ok: true, seat: target };
  }

  // 退出座位。
  // 这一场有进度（局中 / 局间打过 / 已封盘）时保留座位，否则房间虽然还在大厅，
  // 但 mine=false、canResume=false，渲染成禁用的「已封盘」，本人也进不去——形同丢失。
  // 只有纯等人（waiting，还没开打）才真的腾座位。
  leave(userId) {
    const seat = this.seatOf(userId);
    if (seat < 0) return { seat: -1, suspended: false };

    const hasProgress = this.status === 'playing'
      || (this.status === 'finished' && this.roundNo > 0)
      || this.status === 'paused';
    if (hasProgress) {
      // 已封盘的不用再封一次；局中/局间则先自动封盘保住局面。
      if (this.status !== 'paused') {
        const who = this.seats[seat]?.name;
        this.suspend(userId, who);
      }
      this.persist();
      return { seat, suspended: true };
    }
    this.seats[seat] = null;
    return { seat, suspended: false };
  }

  // ── 管理员/房主增强 ──────────────────────────────────────────
  // 房主请离某位真人：仅非对局态可踢（playing 硬拦，中途换人破坏牌局）。
  // 被踢者座位清空，若在封盘态则顺带从其视角结束封盘（座位已不属于他）。
  kickPlayer(hostId, targetUserId) {
    if (Number(hostId) !== Number(this.hostId)) return { ok: false, error: '只有房主可以请离玩家' };
    if (Number(hostId) === Number(targetUserId)) return { ok: false, error: '不能请离自己，可用解散/退出' };
    if (this.status === 'playing') return { ok: false, error: '对局进行中不能请离，可先封盘' };
    const seat = this.seatOf(targetUserId);
    if (seat < 0) return { ok: false, error: '该玩家不在座位上' };
    if (this.seats[seat]?.isAI) return { ok: false, error: '不能请离 AI 牌手' };
    const name = this.seats[seat].name;
    this.seats[seat] = null;
    this.persist();
    return { ok: true, seat, name };
  }

  // 转让房主：仅非对局态，且目标必须是座位上的真人。
  transferHost(hostId, targetUserId) {
    if (Number(hostId) !== Number(this.hostId)) return { ok: false, error: '只有房主可以转让' };
    if (Number(hostId) === Number(targetUserId)) return { ok: false, error: '不能转让给自己' };
    if (this.status === 'playing') return { ok: false, error: '对局进行中不能转让，可先封盘' };
    const seat = this.seatOf(targetUserId);
    if (seat < 0) return { ok: false, error: '目标玩家不在座位上' };
    if (this.seats[seat]?.isAI) return { ok: false, error: '不能转让给 AI 牌手' };
    this.hostId = Number(targetUserId);
    this.persist();
    return { ok: true, seat, name: this.seats[seat].name };
  }

  // 用 AI 补满
  fillWithAI() {
    const filled = [];
    const pool = AI_TIER_NAMES[this.aiTier] || AI_TIER_NAMES[2];
    for (let i = 0; i < 4; i++) {
      if (!this.seats[i]) {
        const name = pool[Math.floor(Math.random() * pool.length)] + (i + 1);
        this.seats[i] = {
          userId: null,
          name,
          isAI: true,
          style: this.aiStyle,      // 用户偏好风格（展示/记账；强度由 aiTier 决定）
          aiTier: this.aiTier,
          connected: true,
        };
        filled.push(i);
      }
    }
    return filled;
  }

  start(seed) {
    if (this.disposed) return { ok: false, error: '房间已解散' };
    if (this.status === 'playing') return { ok: false, error: '已经开始了' };
    // A：封盘房必须先恢复再开局。仅靠 WS 层挡不够——Room.start 是内部统一入口
    // （restartMatch/nextRound 也走它），这里加一道模型层防线，避免整体覆盖封盘局面、
    // 把真人座位填成 AI。
    if (this.status === 'paused') return { ok: false, error: '牌局已封盘，请先恢复' };
    this.fillWithAI();
    const players = this.seats.map((s, i) => ({
      seat: i,
      userId: s.userId,
      name: s.name,
      isAI: s.isAI,
      style: s.style,
      aiTier: s.aiTier ?? this.aiTier,
    }));
    this.game = createGame({
      seed: seed ?? Math.floor(Math.random() * 1e9),
      level: this.level,
      dealerSeat: 0,
      players,
      lastResult: this.lastResult,
    });
    this.roundNo += 1;
    this.status = 'playing';
    return { ok: true };
  }

  // 一局结束：升级、记录进贡依据（同一场内推进）
  finishRound() {
    const g = this.game;
    const r = g && g.result;
    if (!r) {
      this.status = 'finished';
      return;
    }
    // 本场累计分：每局结束按 scoring.js 的规则把本局±分加到座位上（含 AI，供结算展示）。
    if (!Array.isArray(this.matchScores)) this.matchScores = [0, 0, 0, 0];
    const deltas = scoreDeltas(g);
    for (const [seat, d] of Object.entries(deltas)) {
      const s = Number(seat);
      this.matchScores[s] = (Number(this.matchScores[s]) || 0) + (Number(d) || 0);
    }
    const winTeam = Number(r.winnerSeat) % 2;
    const up = Number(r.up) || 1;
    const before = this.teamLevels[winTeam] || this.level;
    const after = advanceLevel(before, up);

    // 过 A：打 A 时头游且队友不是末游（up>=2）即通关
    this.passed = String(before) === 'A' && up >= 2;

    this.teamLevels[winTeam] = after;
    this.lastWinTeam = winTeam;
    this.levelBefore = before;
    this.level = after;                      // 下一局打赢家队的新级数
    this.lastResult = { ranks: r.ranks, level: g.level };
    this.status = 'finished';
  }

  // 过 A 通关后开新的一场：保留房间与座位，两队级数清零回到 2
  restartMatch(seed) {
    if (this.status === 'playing') return { ok: false, error: '牌局进行中' };
    // B：封盘进度（roundNo/teamLevels/matchScores）不能被重开覆盖，先恢复再重开。
    if (this.status === 'paused') return { ok: false, error: '牌局已封盘，请先恢复' };
    this.teamLevels = ['2', '2'];
    this.level = '2';
    this.levelBefore = undefined;
    this.roundNo = 0;
    this.matchScores = [0, 0, 0, 0];   // 新的一场：清零本场累计分
    this.sessionId = null;             // 新的一场：换新的场次 id（下次开局时创建）
    this.lastResult = null;
    this.lastWinTeam = null;
    this.passed = false;
    this.status = 'waiting';
    return this.start(seed);
  }

  // 开下一局：保留座位，按新级数发牌
  nextRound(seed) {
    if (this.status !== 'finished') return { ok: false, error: '当前不能开下一局' };
    if (this.passed) return { ok: false, error: '本场已过 A 通关，请再来一场' };
    this.status = 'waiting';
    const r = this.start(seed);
    return r;
  }

  // ── 封盘 / 恢复 ────────────────────────────────────────
  // 任意在座玩家都能封盘：实际牌局里也是商量一声就停。
  canSuspend(userId) {
    const seat = this.seatOf(userId);
    if (seat < 0) return { ok: false, error: '你不在这个房间' };
    // 局中可封盘（暂停这一局），局间也可封盘（保住整场进度，明天接着打）
    if (this.status !== 'playing' && this.status !== 'finished') {
      return { ok: false, error: '当前没有可封盘的牌局' };
    }
    return { ok: true, seat };
  }

  suspend(userId, name) {
    const chk = this.canSuspend(userId);
    if (!chk.ok) return chk;
    clearTimeout(this._turnTimer);   // 封盘时停掉真人回合托管
    clearTimeout(this._turnLockTimer);
    clearTimeout(this._turnIdleTimer);
    this.turnDeadline = null;
    this.turnSuggestion = null;
    this.pausedFrom = this.status;   // playing 或 finished
    this.status = 'paused';
    this.pausedAt = Date.now();
    this.pausedBy = name || null;
    this.persist();
    return { ok: true };
  }

  canResume(userId) {
    const seat = Math.max(this.seatOf(userId), this.seats.findIndex((s) => s && s.userId === userId));
    if (seat < 0) return { ok: false, error: '你不在这个房间' };
    if (this.status !== 'paused') return { ok: false, error: '牌局没有封盘' };
    return { ok: true, seat };
  }

  resume(userId) {
    const chk = this.canResume(userId);
    if (!chk.ok) return chk;
    if (!this.game) return { ok: false, error: '没有可恢复的牌局' };
    // 回到封盘前的状态：局中封盘就继续打，局间封盘就回到结算界面
    this.status = this.pausedFrom === 'finished' ? 'finished' : 'playing';
    this.pausedFrom = null;
    this.pausedAt = null;
    this.pausedBy = null;
    // 不能删记录：删了这局就只活在内存里，服务一重启就没了。
    // 改成「解封 + 重新落库」，库里始终留着最新的这局。
    this.persist();
    return { ok: true };
  }

  // 写库：封盘、对局中、局间都落库，服务重启后能原样接着打
  persist() {
    try {
      const snap = JSON.stringify(snapshotRoom(this));
      db.prepare(
        `INSERT INTO suspended_rooms (id, host_id, level, round_no, ai_tier, snapshot, paused_at, updated_at)
         VALUES (?,?,?,?,?,?,datetime('now'),datetime('now'))
         ON CONFLICT(id) DO UPDATE SET
           snapshot=excluded.snapshot, level=excluded.level, round_no=excluded.round_no,
           ai_tier=excluded.ai_tier, paused_at=excluded.paused_at, updated_at=datetime('now')`
      ).run(this.id, this.hostId ?? null, this.level ?? null, this.roundNo ?? 0, this.aiTier ?? 2, snap);
      return { ok: true };
    } catch (e) {
      console.error('[suspend] 封盘写库失败', e.message);
      return { ok: false, error: '封盘保存失败' };
    }
  }

  /**
   * 房主即时更新 AI 设置（档位/引擎/风格）。
   * 权限矩阵（2026-12-03 确立）：
   *   房主 + 对局中(playing/paused)：可改档位/引擎（立即生效），风格只读；
   *   房主 + 无对局：三项都可改（作用于将来）；
   *   非房主：一律拒绝（仅自己的 localStorage 偏好，下次建房生效）。
   */
  updateAISettings(userId, { aiTier, aiEngine, aiStyle, aiStyleOnTimeout } = {}) {
    if (userId !== this.hostId) return { ok: false, error: '只有房主能调整当前房间的 AI 设置' };
    // 封盘/等待中：设置作用于「将来新建的房间」，不改当前房间对象。
    // 前端已把偏好写入 localStorage，这里只回执确认，不改 room。
    if (this.status === 'paused' || this.status === 'waiting' || this.status === 'finished') {
      return { ok: true, changed: false, deferred: true, aiTier: this.aiTier, aiEngine: this.engine, aiStyle: this.aiStyle,
               aiStyleOnTimeout: !!this.aiStyleOnTimeout };
    }
    const inGame = this.status === 'playing';
    let changed = false;
    let skipped = [];
    if (aiTier !== undefined) {
      const n = Math.max(1, Math.min(5, Number(aiTier) || 4));
      if (n !== this.aiTier) { this.aiTier = n; changed = true; }
    }
    if (aiEngine !== undefined && typeof aiEngine === 'string' && aiEngine) {
      const eng = sanitizeEngineId(aiEngine);
      if (eng !== this.engine) { this.engine = eng; changed = true; }
    }
    if (aiStyle !== undefined) {
      if (inGame) {
        skipped.push('aiStyle'); // 风格已分配到座位，对局中不可改
      } else if (AI_STYLES.includes(aiStyle) && aiStyle !== this.aiStyle) {
        this.aiStyle = aiStyle; changed = true;
      }
    }
    // L1-3（C）：托管风格开关。与 aiStyle 不同，它对是否「已分配到座位」无影响
    // （座位风格快照在开局写入；这个开关只决定托管出牌那一手用哪个风格），故对局中也可改、立即生效。
    if (aiStyleOnTimeout !== undefined) {
      const v = !!aiStyleOnTimeout;
      if (v !== !!this.aiStyleOnTimeout) { this.aiStyleOnTimeout = v; changed = true; }
    }
    if (changed) this.touch();
    return { ok: true, changed, skipped, aiTier: this.aiTier, aiEngine: this.engine, aiStyle: this.aiStyle,
             aiStyleOnTimeout: !!this.aiStyleOnTimeout };
  }

  publicState(forUserId = null) {
    if (!this.game) {
      return {
        id: this.id,
        status: this.status,
        level: this.level,
        themeName: skuOfRoom(this.id),   // 贵酱令四款产品之一，按房间编号派生
        aiTier: this.aiTier,
        aiEngine: this.engine || DEFAULT_ENGINE,
        aiStyle: this.aiStyle || DEFAULT_ROOM_STYLE,
        // L1-3c：把平台业务默认风格下发给前端，前端不再硬编码 'aggressive'
        defaultStyle: DEFAULT_ROOM_STYLE,
        aiStyleOnTimeout: !!this.aiStyleOnTimeout,
        // 设置权限（前端据此渲染只读态）：房主+无对局=全可编辑；房主+对局中=仅档位/引擎/托管风格可改
        settingsEditable: this.hostId === forUserId && (this.status === 'waiting' || this.status === 'finished' || this.status === 'paused'),
        liveEditable: this.hostId === forUserId && this.status === 'playing',
        seats: this.seats.map((s, i) => ({
          seat: i,
          userId: s?.userId ?? null,
          name: s?.name ?? null,
          avatar: s?.avatar ?? null,
          isAI: s?.isAI ?? false,
          occupied: !!s,
          // 3B-B3 断线感知：无 game 分支也带（房间未开局时同样展示在线态）。
          connected: s ? s.connected !== false : false,
        })),
        hostId: this.hostId,
        // 房主管理操作（请离/转让）：仅非对局态开放，前端据此显示座位操作按钮。
        hostControls: this.hostId === forUserId && this.status !== 'playing',
        mySeat: this.seatOf(forUserId),
        teamLevels: this.teamLevels,
        roundNo: this.roundNo,
        matchScores: this.matchScores || [0, 0, 0, 0],
        passed: !!this.passed,
        lastWinTeam: this.lastWinTeam,
        aiTier: this.aiTier,
        aiStyle: this.aiStyle || DEFAULT_ROOM_STYLE,
        // L1-3c：把平台业务默认风格下发给前端，前端不再硬编码 'aggressive'
        defaultStyle: DEFAULT_ROOM_STYLE,
        aiStyleOnTimeout: !!this.aiStyleOnTimeout,
        pausedAt: this.pausedAt,
        pausedBy: this.pausedBy,
        pausedFrom: this.pausedFrom,
        // 第三阶段 3A：结算分流用——复盘按钮需要本局 matchId（无对局分支一般为 null）。
        matchId: this.matchId ?? null,
      };
    }
    const g = this.game;
    const mySeat = this.seatOf(forUserId);
    return {
      id: this.id,
      status: this.status,
      level: g.level,
      themeName: skuOfRoom(this.id),   // 贵酱令四款产品之一，按房间编号派生
      // L1-3（C）：对局中也要下发这两个值——前端据此渲染「风格只读 + 托管开关可改」
      aiTier: this.aiTier,
      aiStyle: this.aiStyle || DEFAULT_ROOM_STYLE,
        // L1-3c：把平台业务默认风格下发给前端，前端不再硬编码 'aggressive'
        defaultStyle: DEFAULT_ROOM_STYLE,
      aiStyleOnTimeout: !!this.aiStyleOnTimeout,
      seats: this.seats.map((s, i) => ({
        seat: i,
        userId: s?.userId ?? null,
        name: s?.name,
        avatar: s?.avatar ?? null,
        isAI: s?.isAI,
        occupied: !!s,
        // 3B-B3 断线感知：AI 恒在线；真人按最近一次连接状态展示。
        connected: s ? (s.isAI || s.connected !== false) : false,
        cardCount: g.hands[i].length,
        finishRank: g.finishRank[i] ?? null,
      })),
      currentSeat: g.currentSeat,
      lastPlay: g.lastPlay ? { seat: g.lastPlay.seat, cards: g.lastPlay.cards, info: g.lastPlay.info } : null,
      seatPlays: g.seatPlays || {},
      mySeat,
      myHand: mySeat >= 0 ? g.hands[mySeat] : null,
      finishRank: g.finishRank,
      history: g.history,
      result: g.result || null,
      // 第三阶段 3A：结算浮层「复盘本局」按钮据此调 openReplay；
      // 局终 game_finished 自带 room，前端无需额外协议字段。
      matchId: this.matchId ?? null,
      // 本局每人积分增量：由 scoring.js 唯一事实源算出，结算浮层直接读，避免前端硬编码规则漂移。
      deltas: g.result ? scoreDeltas({ finishRank: g.finishRank, result: g.result }) : null,
      // 3C-1b：本局我的酒令分变动（只给本人，不泄露他人余额）
      myJiuling: (this.jiulingSettle || []).find((e) => e.userId === forUserId) || null,
      tribute: g.tributeLog || g.tribute || [],
      tributeTask: g.tributeTask || null,
      phase: g.phase,
      tributeDeadline: this.tributeDeadline || null,
      turnDeadline: this.turnDeadline || null,
      // 建议只对当前回合本人可见，避免泄露给对手
      turnSuggestion: (this.turnSuggestion && this.seats[this.turnSuggestion.seat]?.userId === forUserId)
        ? this.turnSuggestion : null,
      teamLevels: this.teamLevels,
      roundNo: this.roundNo,
      matchScores: this.matchScores || [0, 0, 0, 0],
      nextLevel: this.level,
      passed: !!this.passed,
      lastWinTeam: this.lastWinTeam,
      aiTier: this.aiTier,
      aiEngine: this.engine || DEFAULT_ENGINE,
      aiStyle: this.aiStyle || DEFAULT_ROOM_STYLE,
        // L1-3c：把平台业务默认风格下发给前端，前端不再硬编码 'aggressive'
        defaultStyle: DEFAULT_ROOM_STYLE,
      settingsEditable: this.hostId === forUserId && this.status === 'paused',
      liveEditable: this.hostId === forUserId && this.status === 'playing',
      pausedAt: this.pausedAt,
      pausedBy: this.pausedBy,
      pausedFrom: this.pausedFrom,
      hostId: this.hostId,
      // 房主管理操作（请离/转让）：仅非对局态开放，前端据此显示座位操作按钮。
      hostControls: this.hostId === forUserId && this.status !== 'playing',
      // 本局结束后亮出各家剩余手牌，供摊牌查看（对局中恒为 null）
      revealedHands:
        this.status === 'finished'
          ? Object.fromEntries(g.hands.map((h, i) => [i, h]))
          : null,
    };
  }
}

/**
 * 把某房间名下「开了没打完」的对局收尾（ended_at 置当前时间）。
 * 为什么需要：recordMatchStart 在开局就落一行 ended_at=NULL 的记录（崩溃也留痕），
 * 但一局被放弃时（房间解散/被回收/重开）没有对应的收尾路径 → 留下孤儿对局。
 * 孤儿对局会让 `SELECT count(*) FROM matches WHERE ended_at IS NULL` 恒 > 0，
 * 直接阻塞铁律 6「重启前未完成对局必须为 0」。2026-12-07 实测踩到（259 号）。
 * @param {string} roomId
 * @returns {number} 收尾条数
 */
function closeAbandonedMatches(roomId) {
  if (!roomId) return 0;
  try {
    const info = db.prepare(
      'UPDATE matches SET ended_at=? WHERE room_id=? AND ended_at IS NULL'
    ).run(new Date().toISOString(), String(roomId));
    const n = Number(info.changes) || 0;
    if (n) console.log(`[lobby] 房间 ${roomId} 有 ${n} 局未打完，已标记结束（避免孤儿对局）`);
    return n;
  } catch (e) {
    console.error('[lobby] 收尾未完成对局失败', e.message);
    return 0;
  }
}

/**
 * 启动自检：统计并（可选）收尾历史孤儿对局。
 * 只处理「房间已不存在 / 重启前就挂着的旧记录」，不动正在进行的对局。
 * @param {{dryRun?: boolean, olderThanMs?: number}} opts
 * @returns {{found: number, closed: number, ids: number[]}}
 */
export function auditOrphanMatches({ dryRun = true, olderThanMs = 10 * 60e3 } = {}) {
  let rows = [];
  try {
    // D：封盘中的对局不是孤儿——它会随 suspended_rooms 在重启后被 loadSuspended 恢复。
    // 若把它当孤儿收尾（ended_at 置时间），recordMatch 的幂等短路会让战绩/排行/回放全丢。
    // 有 suspended_rooms 表时排除其 room_id；没有该表的老库/测试库退回原查询。
    let hasSuspended = true;
    try { db.prepare('SELECT 1 FROM suspended_rooms LIMIT 1').get(); }
    catch { hasSuspended = false; }
    const sql = hasSuspended
      ? 'SELECT id, room_id, started_at FROM matches WHERE ended_at IS NULL '
        + 'AND room_id NOT IN (SELECT id FROM suspended_rooms) ORDER BY id'
      : 'SELECT id, room_id, started_at FROM matches WHERE ended_at IS NULL ORDER BY id';
    rows = db.prepare(sql).all();
  } catch (e) {
    console.error('[lobby] 孤儿对局自检失败', e.message);
    return { found: 0, closed: 0, ids: [] };
  }
  const now = Date.now();
  const stale = rows.filter((r) => {
    const t = Date.parse(r.started_at || '');
    // 时间解析不出来就当陈旧处理（宁可收尾也不要永远挂着）
    return !Number.isFinite(t) || now - t > olderThanMs;
  });
  const ids = stale.map((r) => Number(r.id));
  let closed = 0;
  if (!dryRun && ids.length) {
    for (const row of stale) {
      const id = Number(row.id);
      try {
        const info = db.prepare('UPDATE matches SET ended_at=? WHERE id=? AND ended_at IS NULL')
          .run(new Date().toISOString(), id);
        closed += Number(info.changes) || 0;
        if (Number(info.changes)) {
          recordActivity('orphan_match_cleanup', {
            actorType: 'system',
            actorId: null,
            targetType: 'match',
            targetId: String(id),
            detail: { roomId: row.room_id ? String(row.room_id) : null },
          });
        }
      } catch (e) {
        console.error(`[lobby] 收尾孤儿对局 ${id} 失败`, e.message);
      }
    }
    console.log(`[lobby] 孤儿对局自检：发现 ${rows.length} 个，收尾 ${closed} 个`);
  }
  return { found: rows.length, closed, ids };
}

export class Lobby {
  constructor() {
    this.rooms = new Map();
    // 启动即校正房间编号上限：否则重启后 room_1 会与库里恢复的封盘 room_1 撞车。
    bumpRoomSeq(maxUsedRoomSeq());
  }

  create({ host, level, aiTier, aiEngine, aiStyle, aiStyleOnTimeout }) {
    const room = new Room({ host, level, aiTier, aiEngine, aiStyle, aiStyleOnTimeout });
    // 兜底防撞：极端情况（并发创建 / 外部写入）下若仍撞到内存里已有房间，
    // 继续往后找空闲编号，绝不用新房间覆盖已存在的房间。
    while (this.rooms.has(room.id)) {
      room.id = `room_${roomSeq++}`;
    }
    this.rooms.set(room.id, room);
    return room;
  }

  get(id) {
    return this.rooms.get(id);
  }

  // 清理「幽灵房间」：座位上挂的用户已从 users 表删除，谁也进不去
  // （服务端认为座位已满/进行中），必须连同封盘记录一起清掉。
  // 房间很少，逐个查一次库即可；10 秒内只做一次，避免频繁列表时反复查。
  pruneGhosts(force = false) {
    const now = Date.now();
    if (!force && now - (this._lastGhostPrune || 0) < 10e3) return 0;
    this._lastGhostPrune = now;
    const alive = (id) => {
      if (id == null) return true;
      try { return !!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id); }
      catch { return true; } // 查库失败时保守保留，不要误删正常房间
    };
    let removed = 0;
    for (const [id, room] of [...this.rooms]) {
      const humans = room.seats.filter((s) => s && !s.isAI);
      if (!humans.length) continue;
      if (humans.some((s) => alive(s.userId))) continue;
      this.remove(id);
      removed++;
    }
    if (removed) console.log(`[lobby] 清理幽灵房间 ${removed} 个（座位上的用户已被删除）`);
    return removed;
  }

  // 服务启动时把封盘中的房间读回内存
  loadSuspended() {
    let rows = [];
    try {
      rows = db.prepare('SELECT id, snapshot FROM suspended_rooms').all();
    } catch (e) {
      console.error('[suspend] 读取封盘房间失败', e.message);
      return { loaded: 0, failed: 0 };
    }
    let loaded = 0, failed = 0;
    for (const row of rows) {
      try {
        const snap = JSON.parse(row.snapshot);
        // 房主账号已注销：这条封盘记录没有意义，直接丢弃
        let hostGone = false;
        try {
          hostGone = snap.hostId != null && !db.prepare('SELECT 1 FROM users WHERE id = ?').get(snap.hostId);
        } catch { /* 查库失败按存在处理 */ }
        if (hostGone) {
          db.prepare('DELETE FROM suspended_rooms WHERE id = ?').run(row.id);
          console.log(`[suspend] 房间 ${row.id} 的房主已注销，已丢弃`);
          failed++;
          continue;
        }
        const { room, error } = restoreRoom(snap, Room);
        if (!room) {
          console.error(`[suspend] 房间 ${row.id} 恢复失败：${error}，已跳过`);
          db.prepare('DELETE FROM suspended_rooms WHERE id = ?').run(row.id);
          failed++;
          continue;
        }
        this.rooms.set(room.id, room);
        // 恢复出来的房间号也要抬高序列，后续新建房间才不会撞上它。
        bumpRoomSeq(maxUsedRoomSeq());
        loaded++;
      } catch (e) {
        console.error(`[suspend] 房间 ${row.id} 解析失败`, e.message);
        failed++;
      }
    }
    if (loaded || failed) console.log(`[suspend] 恢复封盘房间 ${loaded} 个，失败 ${failed} 个`);
    return { loaded, failed };
  }

  // 3B-B1：按账号找「我仍在座且未结束」的房间，供换设备/清缓存后续局。
  // 只读、零副作用；优先封盘房（paused），其次进行中/结算待开下一局。
  // 回执轻量坐标 + 进度，前端据此展示「继续上次的对局（第N局·打X）」。
  activeRoomFor(userId = null) {
    if (userId == null) return null;
    // 纯只读：幽灵房清理由 list()/定时 sweep 负责，这里不删改任何房间。
    const mine = [...this.rooms.values()]
      .filter((r) => r.seatOf(userId) >= 0 && ['playing', 'finished', 'paused'].includes(r.status))
      .map((r) => ({
        id: r.id,
        status: r.status,
        level: r.level,
        roundNo: r.roundNo,
        paused: r.status === 'paused',
        pausedAt: r.pausedAt ?? null,
      }));
    if (!mine.length) return null;
    // 封盘房优先恢复；同房多状态理论上不会，取第一个即可。
    mine.sort((a, b) => (a.paused === b.paused ? 0 : a.paused ? -1 : 1));
    return mine[0];
  }

  list(userId = null) {
    this.pruneGhosts();
    return [...this.rooms.values()]
      // 结算中（finished）但还有真人在座的房间不能藏：那是「一局打完、等开下一局」，
      // 整场还没结束，藏掉就等于把人的场次弄丢了。只有没人的收尾房间才隐藏。
      .filter((r) => r.status !== 'finished' || r.humanCount() > 0)
      .map((r) => {
        const mySeat = userId != null ? r.seatOf(userId) : -1;
        return {
          id: r.id,
          status: r.status,
          level: r.level,
          themeName: skuOfRoom(r.id),
          players: r.seats.filter(Boolean).length,
          humans: r.seats.filter((s) => s && !s.isAI).length,
          createdAt: r.createdAt,
          aiTier: r.aiTier,
          aiEngine: r.engine || DEFAULT_ENGINE,
          aiStyle: r.aiStyle || null,
          paused: r.status === 'paused',
          pausedAt: r.pausedAt ?? null,
          // 当前用户是否在这桌（含封盘），用于大厅标注和「回到牌桌」
          mine: mySeat >= 0,
          // 满员 / 当前用户能否加入，供大厅按钮判断
          full: r.seats.filter(Boolean).length >= 4,
          canJoin: mySeat >= 0 || r.status === 'waiting',
          mySeat: mySeat >= 0 ? mySeat : null,
          canResume: r.status === 'paused' && mySeat >= 0,
        };
      });
  }

  // 删除房间：内存 + 封盘库记录一起清，避免恢复出已解散的房间
  remove(id) {
    const room = this.rooms.get(id);
    this.rooms.delete(id);
    // E：先掐断这个房间的所有定时器再删库行。否则在途的 20s 托管回调会
    // 在 23 秒后把已解散房间重新写回 suspended_rooms，重启后「复活」。
    if (room && typeof room.dispose === 'function') room.dispose();
    try {
      db.prepare('DELETE FROM suspended_rooms WHERE id = ?').run(id);
    } catch (e) {
      console.error('[lobby] 清理封盘记录失败', e.message);
    }
    // 房间没了，它名下「开了没打完」的对局要收尾，否则会一直挂在
    // matches.ended_at IS NULL 上，阻塞「重启前未完成对局必须为 0」这条铁律。
    closeAbandonedMatches(id);
    return !!room;
  }

  /**
   * 定期回收，解决「房间永远留在列表里」。
   * 三条规则：
   *   1. 空房间（没人也没 AI）——立即回收
   *   2. 只有 AI、没有真人的房间——闲置超过 emptyTTL 回收
   *   3. 封盘中的房间——封盘超过 pausedTTL 回收（库记录一并删除）
   * 对局中和等待中只要有真人在座就不动。
   */
  sweep({ emptyTTL = 0, aiOnlyTTL = 30 * 60e3, pausedTTL = 30 * 24 * 3600e3, now = Date.now() } = {}) {
    const removed = [];
    for (const [id, r] of this.rooms) {
      const idle = now - (r.lastActiveAt || r.createdAt || 0);
      let why = null;

      if (r.status === 'paused') {
        const pausedFor = now - (r.pausedAt || r.lastActiveAt || r.createdAt || 0);
        if (pausedFor > pausedTTL) why = '封盘超期';
      } else if (r.humanCount() === 0) {
        // 一个真人都没有：等待中的空房立即清，进行中的留一会儿（可能只是网络抖动重连）
        if (r.status === 'waiting') why = '空房间';
        else if (idle > aiOnlyTTL) why = '无真人';
      } else if (r.status === 'finished' && idle > (r.roundNo > 0 ? 24 * 3600e3 : aiOnlyTTL)) {
        // 打过的场次停在结算界面，给一天缓冲，别半小时就把整场进度收了
        why = '结算后闲置';
      }

      if (why) {
        this.remove(id);
        removed.push({ id, why });
        recordActivity('room_sweep', {
          actorType: 'system',
          actorId: null,
          targetType: 'room',
          targetId: id,
          detail: { roomId: id, why },
        });
      }
    }
    if (removed.length) {
      console.log(`[lobby] 回收房间 ${removed.length} 个：` +
        removed.map((r) => `${r.id}(${r.why})`).join(' '));
    }
    // 兜底：清掉库里的陈旧封盘记录。上面的循环只能处理「房间在内存里」的情况，
    // 若某条记录对应房间从未成功恢复、或恢复失败时未及删除，它会永远留在库里，
    // 并让房间编号扫描（maxUsedRoomSeq）一直把它算进去。这里按 updated_at 兜底清理。
    this.pruneStaleSuspended(pausedTTL, now);
    return removed;
  }

  /**
   * 库级兜底：删除 updated_at 超过 TTL 的封盘记录（对应房间通常已不在内存）。
   * 只删库里查得到、且内存里没有对应房间的，避免误删刚恢复的房间。
   * @param {number} ttlMs
   * @param {number} now
   * @returns {{pruned: number, ids: string[]}}
   */
  pruneStaleSuspended(ttlMs = 30 * 24 * 3600e3, now = Date.now()) {
    let rows = [];
    try {
      rows = db.prepare('SELECT id, updated_at FROM suspended_rooms').all();
    } catch (e) {
      console.error('[lobby] 读取封盘记录失败', e.message);
      return { pruned: 0, ids: [] };
    }
    const ids = [];
    for (const row of rows) {
      if (this.rooms.has(row.id)) continue; // 内存里还活着的不动，交给上面的循环判定
      // updated_at 是 SQLite 的 'YYYY-MM-DD HH:MM:SS'（UTC），解析失败则保守跳过
      const t = Date.parse(String(row.updated_at || '').replace(' ', 'T') + 'Z');
      if (!Number.isFinite(t)) continue;
      if (now - t <= ttlMs) continue;
      try {
        db.prepare('DELETE FROM suspended_rooms WHERE id = ?').run(row.id);
        ids.push(row.id);
      } catch (e) {
        console.error(`[lobby] 清理封盘记录 ${row.id} 失败`, e.message);
      }
    }
    if (ids.length) console.log(`[lobby] 清理陈旧封盘记录 ${ids.length} 条：${ids.join(' ')}`);
    return { pruned: ids.length, ids };
  }
}

export { AI_STYLES };
