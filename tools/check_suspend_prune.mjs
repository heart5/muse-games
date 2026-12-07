// 库级封盘记录清理测试
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const dir = mkdtempSync(path.join(tmpdir(), 'prune-'));
const dbPath = path.join(dir, 'test.db');
const now = Date.now();
const old = new Date(now - 40 * 24 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
const recent = new Date(now - 3600e3).toISOString().slice(0, 19).replace('T', ' ');
const db = new DatabaseSync(dbPath);
db.exec(`CREATE TABLE matches(id INTEGER PRIMARY KEY, game TEXT, room_id TEXT, started_at TEXT,
  ended_at TEXT, seed INTEGER, level_start INTEGER, round_no INTEGER, tribute TEXT, result TEXT);
  CREATE TABLE suspended_rooms(id TEXT PRIMARY KEY, host_id INTEGER, level TEXT, round_no INTEGER,
  ai_tier INTEGER, snapshot TEXT, paused_at TEXT, updated_at TEXT);`);
db.prepare('INSERT INTO suspended_rooms VALUES (?,?,?,?,?,?,?,?)').run('room_1', 7, '2', 1, 2, '{}', old, old);
db.prepare('INSERT INTO suspended_rooms VALUES (?,?,?,?,?,?,?,?)').run('room_2', 7, '2', 1, 2, '{}', recent, recent);
db.close();
process.env.DB_PATH = dbPath;
const { Lobby } = await import('../platform/lobby.js');
const lb = new Lobby();
// room_2 放内存里"活着"，room_1 不在 → 只该清 room_1
lb.rooms.set('room_2', { id: 'room_2', status: 'paused', pausedAt: now });
const r = lb.pruneStaleSuspended(30 * 24 * 3600e3, now);
const chk = new DatabaseSync(dbPath, { readOnly: true });
const remain = chk.prepare('SELECT id FROM suspended_rooms').all().map((x) => x.id);
chk.close();
console.log(`pruned=${r.pruned} ids=[${r.ids}] 剩余=[${remain}]`);
const ok = r.pruned === 1 && r.ids[0] === 'room_1' && remain.length === 1 && remain[0] === 'room_2';
console.log(ok ? '✅ PASS：只清过期且不在内存的封盘记录' : '❌ FAIL');
process.exit(ok ? 0 : 1);
