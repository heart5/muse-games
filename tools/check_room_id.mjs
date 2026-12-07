// 复现并验证 room_1 撞车修复
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'roomid-'));
const dbPath = path.join(dir, 'test.db');
const db = new DatabaseSync(dbPath);
db.exec(`CREATE TABLE matches(id INTEGER PRIMARY KEY, room_id TEXT);
         CREATE TABLE suspended_rooms(id TEXT PRIMARY KEY, host_id INTEGER, snapshot TEXT);
         CREATE TABLE users(id INTEGER PRIMARY KEY);`);
db.prepare('INSERT INTO users VALUES (7)').run();
// 模拟：历史上用过 room_1..room_5，且 room_1 处于封盘中（这正是用户的现场）
for (let i = 1; i <= 5; i++) db.prepare('INSERT INTO matches VALUES (?,?)').run(i, `room_${i}`);
db.prepare('INSERT INTO suspended_rooms VALUES (?,?,?)').run('room_1', 7, '{}');
db.close();

// 把 lobby 指到临时库
process.env.DB_PATH = dbPath;

const { Lobby, Room, bumpRoomSeq } = await import('../platform/lobby.js');
const lobby = new Lobby();

// 模拟 loadSuspended 恢复 room_1 进内存
const restored = new Room({ host: { id: 7 } });
console.log('restored id =', restored.id, '（期望不再是 room_1）');
lobby.rooms.set(restored.id, restored);

const fresh = lobby.create({ host: { id: 7 } });
console.log('new room id =', fresh.id);
console.log('撞车?', fresh.id === restored.id);
console.log('内存房间数 =', lobby.rooms.size, '（期望 2）');

const ok = fresh.id !== restored.id && lobby.rooms.size === 2 && restored.id !== 'room_1';
console.log(ok ? '\n✅ PASS：新建房间不再与封盘房间撞 id' : '\n❌ FAIL');
process.exit(ok ? 0 : 1);
