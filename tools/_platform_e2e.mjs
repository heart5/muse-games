#!/usr/bin/env node
// L1-3 E2E 支撑：起一个**临时实例**（临时 DB + 随机空闲端口）真实打整局。
// 由 tools/check_platform_style.mjs 在 --e2e 时 import 调用；也可单独执行：
//   node tools/_platform_e2e.mjs --games 2
// 只打自己起的临时实例，不碰 7001 / 7002。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import jwt from 'jsonwebtoken';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PHASE_PLAYING_NUM = 2;   // game.PHASE.PLAYING 的数值（'playing' 为首选判据）

export async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

export async function e2eOne(tmpDir, port, gameIdx) {
  const aiStyle = gameIdx === 0 ? 'aggressive' : 'l13_dirty_style';
  const dbPath = path.join(tmpDir, `e2e-${gameIdx}.db`);
  const out = [];
  const child = spawn(process.execPath, ['platform/server.js'], {
    cwd: ROOT,
    env: { ...process.env, DB_PATH: dbPath, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const logs = [];
  child.stdout.on('data', (d) => logs.push(String(d)));
  child.stderr.on('data', (d) => logs.push(String(d)));
  let ws = null;
  let finished = false;
  try {
    // 等 health
    let up = false;
    for (let i = 0; i < 60; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r.ok) { up = true; break; }
      } catch {}
      await sleep(250);
    }
    if (!up) throw new Error('实例未在 15s 内就绪');

    const db = new DatabaseSync(dbPath);
    db.prepare("INSERT INTO users (username, password_hash, nickname) VALUES (?,?,?)").run('l13', 'x', 'L13');
    const uid = db.prepare('SELECT id FROM users WHERE username = ?').get('l13').id;
    db.close();
    const token = jwt.sign({ uid, username: 'l13', sid: 'l13' }, process.env.JWT_SECRET || 'muse-games-dev-secret-change-me', { expiresIn: '1h' });

    ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
    const state = { room: null, roomId: null, analysisOk: 0, errors: [], ended: null };
    const roomLog = [];   // 最近若干次 room 广播的关键字段，便于定位卡在哪
    let lastRoomAt = 0;
    const waiters = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      state.last = m;
      if (m.type === 'room_created') state.roomId = m.roomId;
      if (m.type === 'room') {
        state.room = m.room;
        const now = Date.now();
        if (m.room && now - lastRoomAt > 1000) {
          lastRoomAt = now;
          roomLog.push(`${new Date(now).toISOString().slice(11, 19)} status=${m.room.status} phase=${m.room.phase} cur=${m.room.currentSeat} my=${m.room.mySeat} cards=${JSON.stringify(m.room.seats?.map((x) => x.cardCount))}`);
          if (roomLog.length > 20) roomLog.shift();
        }
      }
      if (m.type === 'game_started') {
        state.room = m.room || state.room; state.started = true;
      }
      if (m.type === 'analysis') state.analysisOk++;
      if (m.type === 'error') state.errors.push(m.message);
      if (m.type === 'game_finished') {
        try { state.ended = db2match(dbPath); } catch (e) { state.ended = { err: e.message }; }
      }
      for (const w of waiters.splice(0)) w();
    });
    const send = (o) => ws.send(JSON.stringify(o));
    let untilLabel = '';
    const until = (pred, ms = 8000) => new Promise((resolve, reject) => {
      const label = untilLabel;
      const t0 = Date.now();
      const tick = () => {
        if (pred()) return resolve(true);
        if (Date.now() - t0 > ms) return reject(new Error(`等待超时：${label}（server log: ${logs.join('').slice(-400).replace(/\n/g, ' ⏎ ')}；roomLog: ${roomLog.join(' ⏎ ')}）`));
        setTimeout(tick, 50);
      };
      waiters.push(() => {});
      tick();
    });
    await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });

    untilLabel = 'room_created';
    send({ type: 'create_room', level: '2', aiTier: 2, aiEngine: 'v1', aiStyle });
    await until(() => state.roomId);
    untilLabel = 'game_started';
    send({ type: 'start_game', roomId: state.roomId, seed: 20261206 + gameIdx * 7 });
    await until(() => state.started);
    out.push(`请求 aiStyle=${aiStyle} → room.aiStyle=${state.room?.aiStyle ?? '?'}`);

    // 真人座位：轮到自己就出牌。状态以「主动 join_room 取快照」为准——
    // afterAction 只广播 { type:'action_done' } 而不带 room，靠被动推送会永远停在开局快照。
    // join_room 对已在座的玩家只回一份 publicState（playing 分支仅重新调度 AI，属读操作）。
    const t0 = Date.now();
    let analysisDeadline = null;
    while (!state.ended && Date.now() - t0 < 240000) {
      send({ type: 'join_room', roomId: state.roomId });
      await sleep(80);
      const r = state.room;
      if (!r || r.status === 'finished' || r.status === 'paused') break;
      if (r.phase !== 'playing' && r.phase !== PHASE_PLAYING_NUM) { await sleep(150); continue; }
      if (r.currentSeat !== r.mySeat) { await sleep(150); continue; }
      // 真人回合：turnSuggestion 由服务端 scheduleAITurn（:501 decideWith）生成，随本次快照下发。
      // analysis（analyzeFor :630）是独立通道：只在确实轮到自己时请求一次（round 内去重）。
      if (r.turnDeadline !== analysisDeadline) {
        analysisDeadline = r.turnDeadline;   // 每个真人回合只请求一次
        send({ type: 'analysis', roomId: state.roomId, tier: 5 });
        await sleep(60);
      }
      const s = state.room.turnSuggestion;
      if (!s) { await sleep(150); continue; }
      // turnSuggestion.cards 是牌的 **id 数组**；play_cards 要带 id 的牌对象 → 用 myHand 映射回去
      // （play() 只按 id 认牌，rank/suit 原样沿用服务端下发的本手牌）。
      const hand = new Map((r.myHand || []).map((c) => [c.id, c]));
      const cards = (s.cards || []).map((id) => hand.get(id)).filter(Boolean);
      if (s.action === 'play' && cards.length === s.cards.length) send({ type: 'play_cards', roomId: state.roomId, cards });
      else send({ type: 'pass', roomId: state.roomId });
      await sleep(300);
    }
    untilLabel = 'game_finished';
    await until(() => state.ended, 20000);
    return { state, out, logs, dbPath, roomLog };
  } finally {
    try { ws?.close(); } catch {}
    child.kill('SIGTERM');
    await sleep(400);
    try { child.kill('SIGKILL'); } catch {}
  }
}

export function db2match(dbPath) {
  const d = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = d.prepare('SELECT id, ended_at FROM matches ORDER BY id DESC LIMIT 1').get();
    const players = row ? d.prepare('SELECT seat, is_winner, ai_style, ai_tier, display_name FROM match_players WHERE match_id = ? ORDER BY seat').all(row.id) : [];
    return { matchId: row?.id ?? null, endedAt: row?.ended_at ?? null, players };
  } finally { d.close(); }
}


// ── 单独运行 ────────────────────────────────────────────────
export async function runE2E(games = 2) {
  const tmpDir = mkdtempSync(path.join(tmpdir(), 'l13-e2e-'));
  const results = [];
  try {
    for (let gi = 0; gi < games; gi++) {
      const port = await freePort();
      const r = await e2eOne(tmpDir, port, gi);
      results.push({ gi, port, ...r });
      console.error(`[e2e] 局#${gi + 1} 完成 match=${r.state?.ended?.matchId ?? '-'} analysis=${r.state?.analysisOk}`);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const gi = process.argv.indexOf('--games');
  const n = gi >= 0 ? Math.max(1, Number(process.argv[gi + 1]) || 2) : 2;
  const rs = await runE2E(n);
  for (const r of rs) {
    console.log(JSON.stringify({ game: r.gi + 1, port: r.port, result: r.out, ended: r.state.ended,
      analysis: r.state.analysisOk, errors: r.state.errors,
      crashLines: r.logs.join('').split('\n').filter((l) => /Error|Cannot|\[ws error\]/.test(l)).slice(0, 5) }));
  }
  process.exit(0);
}
