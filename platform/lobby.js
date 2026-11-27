// 大厅与房间管理
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/ai.js';

const AI_STYLES = ['aggressive', 'conservative', 'balanced'];
const AI_NAMES = {
  aggressive: ['猛张飞', '急先锋', '锋刃'],
  conservative: ['老谋深算', '稳如泰山', '守拙'],
  balanced: ['中流砥柱', '权衡', '不动如山'],
};

let roomSeq = 1;

export class Room {
  constructor({ host, level = '2' }) {
    this.id = `room_${roomSeq++}`;
    this.hostId = host.id;
    this.level = level;      // 当前打的级数
    this.seats = [null, null, null, null];
    this.game = null;
    this.status = 'waiting'; // waiting | playing | finished
    this.createdAt = Date.now();
    this.timer = null;
    this.agentLog = [];
  }

  seatOf(userId) {
    return this.seats.findIndex((s) => s && s.userId === userId);
  }

  sit(userId, name, seat) {
    if (this.status === 'playing') return { ok: false, error: '牌局进行中' };
    const current = this.seatOf(userId);
    const target = seat ?? this.seats.findIndex((s) => s === null);
    if (target < 0 || target > 3) return { ok: false, error: '没有空位' };
    if (this.seats[target] && target !== current) return { ok: false, error: '座位已被占' };

    // 已在座且选的是同一座位：无操作
    if (current === target) return { ok: true, seat: target };

    // 换座：先腾出原座位
    if (current >= 0) this.seats[current] = null;

    // 若目标座位上只有 AI，把 AI 赶走
    this.seats[target] = { userId, name, isAI: false, connected: true };
    return { ok: true, seat: target };
  }

  leave(userId) {
    const seat = this.seatOf(userId);
    if (seat >= 0 && this.status !== 'playing') this.seats[seat] = null;
    return seat;
  }

  // 用 AI 补满
  fillWithAI() {
    const filled = [];
    for (let i = 0; i < 4; i++) {
      if (!this.seats[i]) {
        const style = AI_STYLES[i % 3];
        const pool = AI_NAMES[style];
        const name = pool[Math.floor(Math.random() * pool.length)] + (i + 1);
        this.seats[i] = { userId: null, name, isAI: true, style, connected: true };
        filled.push(i);
      }
    }
    return filled;
  }

  start(seed) {
    if (this.status === 'playing') return { ok: false, error: '已经开始了' };
    this.fillWithAI();
    const players = this.seats.map((s, i) => ({
      seat: i,
      userId: s.userId,
      name: s.name,
      isAI: s.isAI,
      style: s.style,
    }));
    this.game = createGame({
      seed: seed ?? Math.floor(Math.random() * 1e9),
      level: this.level,
      dealerSeat: 0,
      players,
    });
    this.status = 'playing';
    return { ok: true };
  }

  publicState(forUserId = null) {
    if (!this.game) {
      return {
        id: this.id,
        status: this.status,
        level: this.level,
        seats: this.seats.map((s, i) => ({
          seat: i,
          name: s?.name ?? null,
          isAI: s?.isAI ?? false,
          occupied: !!s,
        })),
        hostId: this.hostId,
        mySeat: this.seatOf(forUserId),
      };
    }
    const g = this.game;
    const mySeat = this.seatOf(forUserId);
    return {
      id: this.id,
      status: this.status,
      level: g.level,
      seats: this.seats.map((s, i) => ({
        seat: i,
        name: s?.name,
        isAI: s?.isAI,
        occupied: !!s,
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
      tribute: g.tribute,
      phase: g.phase,
    };
  }
}

export class Lobby {
  constructor() {
    this.rooms = new Map();
  }

  create({ host, level }) {
    const room = new Room({ host, level });
    this.rooms.set(room.id, room);
    return room;
  }

  get(id) {
    return this.rooms.get(id);
  }

  list() {
    return [...this.rooms.values()]
      .filter((r) => r.status !== 'finished')
      .map((r) => ({
        id: r.id,
        status: r.status,
        level: r.level,
        players: r.seats.filter(Boolean).length,
        humans: r.seats.filter((s) => s && !s.isAI).length,
        createdAt: r.createdAt,
      }));
  }

  remove(id) {
    this.rooms.delete(id);
  }
}

export { AI_STYLES };
