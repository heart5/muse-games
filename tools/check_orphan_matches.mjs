// 孤儿对局自检：验证「开了没打完」的对局能被收尾
//
// 背景：recordMatchStart 开局就落 ended_at=NULL 的记录（崩溃也留痕），
// 但一局被放弃时（房间解散/回收/重开）没有收尾路径 → 孤儿对局。
// 孤儿对局让 `SELECT count(*) FROM matches WHERE ended_at IS NULL` 恒 > 0，
// 阻塞铁律 6「重启前未完成对局必须为 0」。2026-12-07 实测踩到（259 号）。
//
// 用法: node tools/check_orphan_matches.mjs
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'orphan-'));
const dbPath = path.join(dir, 'test.db');

// 建库：一条「刚开」的对局（不应被收尾）+ 一条「很久以前」的孤儿（应被收尾）
const setup = new DatabaseSync(dbPath);
setup.exec(`CREATE TABLE matches(
  id INTEGER PRIMARY KEY, game TEXT, room_id TEXT, started_at TEXT,
  ended_at TEXT, seed INTEGER, level_start INTEGER, round_no INTEGER,
  tribute TEXT, result TEXT);
  CREATE TABLE match_players(id INTEGER PRIMARY KEY, match_id INTEGER, seat INTEGER,
  user_id INTEGER, ai_style TEXT, ai_tier INTEGER, display_name TEXT,
  is_winner INTEGER, finish_rank INTEGER);`);
const now = Date.now();
const fresh = new Date(now - 60e3).toISOString();          // 1 分钟前：视为进行中
const stale = new Date(now - 120 * 60e3).toISOString();    // 2 小时前：孤儿
setup.prepare('INSERT INTO matches VALUES (1,?,?,?,NULL,?,?,?,?,NULL)')
  .run('guandan', 'room_9', stale, 111, 2, 1, '[]');
setup.prepare('INSERT INTO matches VALUES (2,?,?,?,NULL,?,?,?,?,NULL)')
  .run('guandan', 'room_9', fresh, 222, 2, 2, '[]');
setup.close();

process.env.DB_PATH = dbPath;

const { auditOrphanMatches } = await import('../platform/lobby.js');

// 1) dryRun：只报告，不改数据
const dry = auditOrphanMatches({ dryRun: true });
let ok = dry.found === 2 && dry.ids.length === 1 && dry.ids[0] === 1;
console.log(`dryRun: found=${dry.found} ids=[${dry.ids}] 期望 found=2 ids=[1]`);
console.log(ok ? '  OK  dryRun 只识别陈旧孤儿，且不改数据' : '  FAIL dryRun 判定错误');

// 2) 真跑：只收尾陈旧那条，刚开的那条必须留
const real = auditOrphanMatches({ dryRun: false });
const check = new DatabaseSync(dbPath, { readOnly: true });
const row1 = check.prepare('SELECT ended_at FROM matches WHERE id=1').get();
const row2 = check.prepare('SELECT ended_at FROM matches WHERE id=2').get();
check.close();
const ok2 = real.closed === 1 && row1 && row1.ended_at && row2 && row2.ended_at === null;
console.log(`真跑: closed=${real.closed} 陈旧局已收尾=${!!(row1 && row1.ended_at)} 新局仍是进行中=${row2 && row2.ended_at === null}`);
console.log(ok2 ? '  OK  只收尾过期孤儿，进行中的对局不受影响' : '  FAIL 收尾范围错误');

const pass = ok && ok2;
console.log(pass ? '\n✅ PASS：孤儿对局自检按「过期」判定，不误伤进行中对局' : '\n❌ FAIL');
process.exit(pass ? 0 : 1);
