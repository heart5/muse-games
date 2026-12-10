// 陈年游客账号清理（guest sweep）
//
// 背景：ac44e34 加了游客一键试玩（POST /api/auth/guest → users.is_guest=1）。
// 游客的密码是随机 24hex，用户自己不知道，没法登录、也不会被"找回密码"。
// 试玩过的游客如果一直不转正（/api/auth/claim），就永久占着 users 一行 + 若干 sessions 行。
// 本脚本给这些「未转正的陈年游客」做定时清理。
//
// ─── 判据（已查 schema 后定，见下方"实际采用"）──────────────────────────
// users 表只有 created_at / last_login 两列时间，没有 last_active。
// sessions 表（platform/db.js）有时间列 last_seen，且 user_id 外键关联 users(id)。
// recordSession() 在每次 /guest、/register、/login、/claim 时写一行，
// touchSession() 在每次 requireAuth 通过时刷新 last_seen —— 也就是说
// last_seen 是"该账号最后一次真实活动"的准确记录。
//
// ⇒ 实际采用「最后活动时间」判据：
//      COALESCE(MAX(sessions.last_seen), users.created_at) 距今 > 30 天
//   即：账号最后一个会话的最后活动 30 天前；若一个会话都没有，用账号创建时间。
//   退化为 created_at 的情形在 SQL 里由 COALESCE 兜底，不需要分支。
//
// ─── 保留规则（级联核查）────────────────────────────────────────────
// 删除前先查该游客 id 是否出现在 match_players(user_id) 里。
//   · 出现在 match_players 里 → 打过真人对局，整号保留（跳过）。
//     原因：match_players 是对局归属行，直接删它会让 matches/match_actions 里的
//     对局变成"缺人的对局"，历史回放/统计不完整；而 matches/match_actions 是全局
//     对局记录，本脚本一律不动。所以打过对局的游客号宁可留着，也不做半截删除。
//   · 从没进过房间的"纯幽灵号" → 删。
//
// ─── 删除顺序（只对通过上面核查的号）────────────────────────────────
//   1) DELETE FROM sessions WHERE user_id = ?
//   2) DELETE FROM users    WHERE id = ? AND is_guest = 1   （带 is_guest 守卫，防误删转正号）
//   两步都在一个 BEGIN IMMEDIATE 事务里，任何一步出错整条回滚。
//
// ─── 安全阀 ────────────────────────────────────────────────────────
//   默认 dry（只打印，不写库）；显式 --go 才真删。
//   每条 DELETE 在执行前都先 console.log 出来，保证"只执行已打印的删除"。
//   dry 用 readOnly 方式打开数据库，连 -wal 增量都不留；go 才可写。
//   尊重 DB_PATH / DATA_DIR（与 platform/db.js 同口径）；本脚本绝不建表、不做迁移，
//   schema 不对就退出让人先跑一次服务。
//   DB 文件不存在直接报错退出，避免 node:sqlite 顺手建个空库。
//
// ─── 退出码 ────────────────────────────────────────────────────────
//   0 = 无候选（或 --go 成功删完）；1 = 出错。
//
// ─── 定时（生产已上线：systemd timer，2026-12-10）──────────────────
//   本项目部署走 deploy.sh 的 systemd 服务风格；生产机的定时采用 systemd timer
//   （OnCalendar=Mon 04:00，Persistent=true），与 muse-games.service 同风格。
//   生产 unit（/etc/systemd/system/muse-guest-sweep.{service,timer}）：
//     [Service] Type=oneshot, User=baiyefeng,
//     WorkingDirectory=/home/baiyefeng/Codebase/muse-games,
//     ExecStart=/usr/local/bin/node tools/guest-sweep.mjs --go
//     （服务无 DB_PATH 覆盖，脚本按默认 data/muse.db 走，与服务端同库）
//   日志走 journalctl -u muse-guest-sweep.service（baiyefeng 无 /var/log 写权限，
//   原 crontab 推荐行的 >> /var/log/... 在生产不可用，已废弃）。
//   crontab 与 systemd timer 不要同时上，避免重复删。
//
// 用法：
//   node tools/guest-sweep.mjs          # 预演（默认 dry）
//   node tools/guest-sweep.mjs --go     # 真删
//   DB_PATH=/tmp/x.db node tools/guest-sweep.mjs --dry
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const dbPath = process.env.DB_PATH || path.join(dataDir, 'muse.db');

const AGE_DAYS = 30;
const args = process.argv.slice(2);
const GO = args.includes('--go');
const DRY = !GO || args.includes('--dry'); // 显式 --go 才真删；--dry 优先于 --go

const log = (...a) => console.log(...a);

function die(msg) {
  console.error('[guest-sweep] 出错：' + msg);
  process.exit(1);
}

function main() {
  if (!fs.existsSync(dbPath)) die(`数据库不存在：${dbPath}（拒绝新建空库，请检查 DB_PATH）`);

  // dry 用只读打开：不给生产库留下 -wal/-shm 增量文件，也天然防误写。
  // go 必须能写；真正的安全保证是「先打印再执行 + is_guest=1 守卫 + 单事务」。
  let db;
  try {
    db = new DatabaseSync(dbPath, DRY ? { readOnly: true } : {});
  } catch (e) {
    die(`无法打开数据库 ${dbPath}${DRY ? '（只读模式）' : ''}：${e.message}`);
  }

  // ── schema 自检：列名不对就退出，不去猜
  const cols = (t) => {
    try {
      return new Set(db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name));
    } catch {
      return new Set();
    }
  };
  const uCols = cols('users');
  const sCols = cols('sessions');
  const mpCols = cols('match_players');
  // 缺 users 表 = 多半指错了库（或老库还没跑过 db.js 迁移）；单独给明确提示
  if (!uCols.size) die(`不是 muse-games 的数据库：${dbPath} 里没有 users 表。请确认 DB_PATH（服务启动时 platform/db.js 会建表/迁移）`);
  if (!uCols.has('is_guest')) die('users 表缺 is_guest 列：老库尚未迁移。先正常启动一次服务（node platform/server.js）让 db.js 补列，再跑本脚本');
  if (!uCols.has('created_at')) die('users 表缺 created_at 列');
  if (!sCols.has('user_id') || !sCols.has('last_seen')) die('sessions 表缺 user_id/last_seen 列，判据无法成立，拒绝执行');
  if (!mpCols.has('user_id')) die('match_players 表缺 user_id 列，无法做对局史核查，拒绝执行');

  log(`[guest-sweep] 模式：${DRY ? 'DRY（只看不删）' : 'GO（真删）'}`);
  log(`[guest-sweep] 数据库：${dbPath}`);
  log(`[guest-sweep] 判据：账号最后活动（MAX(sessions.last_seen)，无会话则 users.created_at）距今 > ${AGE_DAYS} 天，且 is_guest=1`);
  log(`[guest-sweep] 保留：出现在 match_players（打过对局）的游客整号保留，不删 sessions/match_players/matches`);

  // ── 1. 候选：陈年未转正游客
  //   age_ts = 账号最后活动时间；age_days = 距今天数
  let candidates;
  try {
    candidates = db.prepare(`
      SELECT u.id, u.username, u.nickname, u.created_at,
             (SELECT MAX(s.last_seen) FROM sessions s WHERE s.user_id = u.id) AS last_seen,
             CAST(julianday('now') - julianday(
               COALESCE((SELECT MAX(s.last_seen) FROM sessions s WHERE s.user_id = u.id), u.created_at)
             ) AS INTEGER) AS age_days
      FROM users u
      WHERE u.is_guest = 1
      ORDER BY u.id
    `).all();
  } catch (e) {
    die(`候选查询失败：${e.message}`);
  }

  const stale = candidates.filter((c) => c.age_days > AGE_DAYS);

  // ── 2. 级联核查：谁打过对局 → 保留
  const hasMatch = db.prepare('SELECT 1 AS x FROM match_players WHERE user_id = ? LIMIT 1');
  const sessCnt = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?');
  const doomed = [];
  const kept = [];
  for (const c of stale) {
    if (hasMatch.get(c.id)) kept.push({ ...c, why: '有对局史（match_players 命中），整号保留' });
    else doomed.push({ ...c, sessions: sessCnt.get(c.id).n });
  }

  // ── 3. 打印清单
  log('');
  log(`[guest-sweep] 游客总数 ${candidates.length}，其中陈年 > ${AGE_DAYS} 天 ${stale.length}，` +
      `将删除 ${doomed.length}，保留 ${kept.length}`);
  log('');
  log('=== 将删除的账号清单（id / username / created_at / 最后活动 / 会话数 / 原因）===');
  if (!doomed.length) {
    log('(无)');
  } else {
    for (const d of doomed) {
      log(`  id=${d.id}  username=${d.username}  created_at=${d.created_at}  ` +
          `last_seen=${d.last_seen || '-'}  最后活动 ${d.age_days}天前  sessions=${d.sessions}  ` +
          `原因=游客未转正且${d.age_days}天无活动，从未进入对局`);
    }
  }
  if (kept.length) {
    log('');
    log('=== 陈年但保留（有对局史）===');
    for (const k of kept) {
      log(`  id=${k.id}  username=${k.username}  created_at=${k.created_at}  ` +
          `最后活动 ${k.age_days}天前  原因=${k.why}`);
    }
  }

  // ── 4. 执行（dry 到此为止）
  if (DRY) {
    log('');
    log(`[guest-sweep] DRY 模式，未写入任何数据。加 --go 才会真删上面的 ${doomed.length} 个账号。`);
    return 0;
  }

  if (!doomed.length) {
    log('');
    log('[guest-sweep] GO 模式：无候选，未做任何写入。');
    return 0;
  }

  // 逐条：打印 SQL → 执行 → 打印结果；整条包在事务里，出错回滚
  const delSessions = db.prepare('DELETE FROM sessions WHERE user_id = ?');
  const delUser = db.prepare('DELETE FROM users WHERE id = ? AND is_guest = 1');
  let deleted = 0;
  let failed = 0;

  log('');
  log('[guest-sweep] 开始逐条删除（每条先打印 SQL，再执行）');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const d of doomed) {
      log(`  [${d.id}] DELETE FROM sessions WHERE user_id = ${d.id};`);
      const r1 = delSessions.run(d.id);
      log(`  [${d.id}]   → sessions 删除 ${r1.changes} 行`);
      log(`  [${d.id}] DELETE FROM users WHERE id = ${d.id} AND is_guest = 1;`);
      const r2 = delUser.run(d.id);
      if (!r2.changes) {
        // 事务中不要继续删别的号，直接回滚整体
        throw new Error(`用户 ${d.id} 删除 0 行（可能已被转正/并发删除），整批回滚`);
      }
      log(`  [${d.id}]   → users 删除 ${r2.changes} 行  ✓ ${d.username} 已删除`);
      deleted++;
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error(`[guest-sweep] 删除失败并已回滚：${e.message}`);
    return 1;
  }

  // ── 5. 复查
  const still = doomed.map((d) => db.prepare('SELECT id FROM users WHERE id = ?').get(d.id)).filter(Boolean);
  for (const s of still) {
    console.error(`[guest-sweep] 复查失败：users 里仍有 id=${s.id}`);
    failed++;
  }
  log('');
  log(`[guest-sweep] 完成：删除 ${deleted} 个账号，保留 ${kept.length} 个（有对局史），复查残留 ${failed} 个。`);
  return failed ? 1 : 0;
}

process.exit(main());
