// 管理员 API：仅 owner(env ADMIN_IDS) 与 admin(role=admin) 可用。
// 所有接口挂 requireAuth + requireAdmin；身份每次从 env/DB 现读，不信前端自报。
import express from 'express';
import db from './db.js';
import { requireAuth, requireAdmin, isOwner, isAdmin, isBanned } from './auth.js';
import { lobby } from './ws.js';
import { skuOfRoom } from './lobby.js';
import { clientIP } from './device.js';
import { DEFAULT_ENGINE } from '../games/guandan/engines/index.js';

const router = express.Router();
router.use(requireAuth, requireAdmin);

// ── 通用小工具 ──────────────────────────────────────────────────────
function intParam(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.trunc(n), min), max);
}
function limitOf(v, def = 200) {
  if (v === undefined || v === null || v === '') return def;
  return intParam(v, def, 1, 200);
}
function offsetOf(v) {
  return intParam(v, 0, 0, 1000000000);
}
function addTimeFilter(cond, args, query, col) {
  if (query.from !== undefined && query.from !== '' && Number.isFinite(Number(query.from))) {
    cond.push(`${col} >= ?`);
    args.push(Number(query.from));
  }
  if (query.to !== undefined && query.to !== '' && Number.isFinite(Number(query.to))) {
    cond.push(`${col} <= ?`);
    args.push(Number(query.to));
  }
}
function hasColumn(table, col) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  } catch {
    return false;
  }
}
function distinctActions(table) {
  try {
    return db.prepare(`SELECT DISTINCT action FROM ${table} ORDER BY action`).all().map((r) => r.action);
  } catch {
    return [];
  }
}

// 审计 detail：调用方传对象时序列化为 JSON 字符串（已是字符串则保持），
// 递归剔除敏感键、截断 500 字符；不存密码/验证码/明文邮箱/手牌等。
const AUDIT_SENSITIVE = /pass|pwd|code|token|secret|email|card|hand|tribute|cookie/i;
function sanitizeAudit(v, depth) {
  if (v === null || v === undefined) return null;
  if (depth > 8) return '[truncated]';
  if (typeof v === 'string') return v.slice(0, 500);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => sanitizeAudit(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (AUDIT_SENSITIVE.test(k)) continue;
      out[k] = sanitizeAudit(val, depth + 1);
    }
    return out;
  }
  return null;
}
function auditDetail(detail) {
  if (detail === null || detail === undefined) return null;
  if (typeof detail === 'string') return detail.slice(0, 500);
  try {
    const json = JSON.stringify(sanitizeAudit(detail, 0));
    if (!json || json === 'null') return null;
    return json.length > 500 ? json.slice(0, 500) : json;
  } catch {
    return null;
  }
}
function audit(adminId, action, targetId, detail) {
  try {
    db.prepare('INSERT INTO admin_audit (admin_id, action, target_id, detail, ts) VALUES (?,?,?,?,?)')
      .run(adminId, action, targetId ?? null, auditDetail(detail), Date.now());
  } catch (e) {
    console.error('[admin] 审计写入失败', e.message);
  }
}

// 我是谁：owner 还是 admin（前端据此决定能否增减 admin）。
router.get('/me', (req, res) => {
  const row = db.prepare('SELECT nickname, username FROM users WHERE id = ?').get(req.uid);
  res.json({
    uid: req.uid,
    nickname: row?.nickname || row?.username || '',
    owner: isOwner(req.uid),
    admin: isAdmin(req.uid),
  });
});

// 玩家列表：脱敏（不返回 password_hash / email 明文）。
// 追加字段：jiuling、email_masked、login_count、match_count、win_count、first_source、last_seen_ts。
router.get('/players', (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const limit = limitOf(req.query.limit, 200);
  const offset = offsetOf(req.query.offset);
  const args = [q, like, like, /^\d+$/.test(q) ? Number(q) : -1];
  const where = `(? = '' OR u.username LIKE ? OR u.nickname LIKE ? OR u.id = ?)`;
  const extra = [];
  if (hasColumn('users', 'jiuling')) extra.push('u.jiuling');
  else extra.push('0 AS jiuling');
  if (hasColumn('users', 'email')) {
    extra.push(`CASE WHEN u.email IS NULL OR u.email = '' THEN NULL
                     WHEN instr(u.email, '@') <= 0 THEN substr(u.email, 1, 2) || '***'
                     ELSE substr(u.email, 1, 2) || '***@' || substr(u.email, instr(u.email, '@') + 1)
                END AS email_masked`);
  } else {
    extra.push('NULL AS email_masked');
  }
  extra.push(
    `(SELECT COUNT(*) FROM login_log l WHERE l.uid = u.id) AS login_count`,
    `(SELECT COUNT(*) FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = u.id) AS match_count`,
    `(SELECT COUNT(*) FROM match_players mp JOIN matches m ON m.id = mp.match_id WHERE mp.user_id = u.id AND mp.is_winner = 1) AS win_count`,
    `(SELECT l.source FROM login_log l WHERE l.uid = u.id ORDER BY l.ts ASC, l.id ASC LIMIT 1) AS first_source`,
    `(SELECT MAX(l.ts) FROM login_log l WHERE l.uid = u.id) AS last_seen_ts`
  );
  let rows;
  let total;
  try {
    rows = db.prepare(
      `SELECT u.id, u.username, u.nickname, u.avatar, u.role, u.banned, u.is_guest, u.is_test,
              u.created_at, u.last_login, ${extra.join(', ')}
       FROM users u
       WHERE ${where}
       ORDER BY u.id LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
    total = db.prepare(`SELECT COUNT(*) n FROM users u WHERE ${where}`).get(...args).n;
  } catch (e) {
    // 老库缺列/缺表时退回原有最小查询，保证接口向后兼容
    console.error('[admin] players 扩展字段查询失败，退回基础字段', e.message);
    rows = db.prepare(
      `SELECT id, username, nickname, avatar, role, banned, is_guest, is_test, created_at, last_login
       FROM users WHERE ? = '' OR username LIKE ? OR nickname LIKE ? OR id = ?
       ORDER BY id LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
    total = db.prepare(
      `SELECT COUNT(*) n FROM users WHERE ? = '' OR username LIKE ? OR nickname LIKE ? OR id = ?`
    ).get(...args).n;
  }
  res.json({
    players: rows.map((r) => ({ ...r, owner: isOwner(r.id), banned: !!r.banned, is_test: !!r.is_test })),
    total, limit, offset,
  });
});

// 标记/取消测试号：仅 owner 可操作。统计与玩家列表默认排除，登录记录保留全量供审计。
router.post('/mark-test', (req, res) => {
  if (!isOwner(req.uid)) return res.status(403).json({ error: '只有 owner 能标记测试号' });
  const targetId = Number(req.body?.userId);
  const val = req.body?.isTest ? 1 : 0;
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: '用户 id 无效' });
  const target = db.prepare('SELECT id, is_test FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  if (isOwner(targetId)) return res.status(403).json({ error: 'owner 不可标记为测试号' });
  db.prepare('UPDATE users SET is_test = ? WHERE id = ?').run(val, targetId);
  audit(req.uid, val ? 'mark_test' : 'unmark_test', targetId, {
    before: { is_test: !!target.is_test }, after: { is_test: !!val }, ip: clientIP(req),
  });
  res.json({ ok: true, userId: targetId, isTest: !!val });
});

function setBanned(req, res, banned) {
  const targetId = Number(req.body?.userId);
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: '用户 id 无效' });
  const target = db.prepare('SELECT id, banned FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  if (isOwner(targetId)) return res.status(403).json({ error: '不能封禁 owner' });
  if (Number.isInteger(req.uid) && targetId === req.uid) return res.status(403).json({ error: '不能封禁自己' });
  db.prepare('UPDATE users SET banned = ? WHERE id = ?').run(banned ? 1 : 0, targetId);
  // 封禁时踢掉该用户所有在线 WS 连接
  if (banned) {
    try { globalThis.__kickUserSockets?.(targetId); } catch { /* 模块未暴露时跳过 */ }
  }
  audit(req.uid, banned ? 'ban' : 'unban', targetId, {
    before: { banned: !!target.banned }, after: { banned: !!banned }, ip: clientIP(req),
  });
  res.json({ ok: true, userId: targetId, banned: !!banned });
}

router.post('/ban', (req, res) => setBanned(req, res, true));
router.post('/unban', (req, res) => setBanned(req, res, false));

// 设置/取消 admin：仅 owner 可操作。
function setRole(req, res, makeAdmin) {
  if (!isOwner(req.uid)) return res.status(403).json({ error: '只有 owner 能增减管理员' });
  const targetId = Number(req.body?.userId);
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: '用户 id 无效' });
  const target = db.prepare('SELECT id, role FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  if (isOwner(targetId)) return res.status(403).json({ error: 'owner 身份由 env 固定，不可改' });
  const nextRole = makeAdmin ? 'admin' : 'player';
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(nextRole, targetId);
  audit(req.uid, makeAdmin ? 'grant_admin' : 'revoke_admin', targetId, {
    before: { role: target.role }, after: { role: nextRole }, ip: clientIP(req),
  });
  res.json({ ok: true, userId: targetId, role: nextRole });
}

router.post('/grant-admin', (req, res) => setRole(req, res, true));
router.post('/revoke-admin', (req, res) => setRole(req, res, false));

// 房间总览：只读快照，不泄露手牌。
router.get('/rooms', (req, res) => {
  const rooms = [...lobby.rooms.values()].map((r) => {
    const host = r.hostId ? db.prepare('SELECT nickname, username FROM users WHERE id = ?').get(r.hostId) : null;
    return {
      id: r.id,
      status: r.status,
      level: r.level,
      roundNo: r.roundNo,
      hostId: r.hostId,
      hostName: host ? (host.nickname || host.username) : null,
      humans: r.seats.filter((s) => s && !s.isAI).length,
      occupied: r.seats.filter(Boolean).length,
      pausedAt: r.pausedAt ?? null,
      lastActiveAt: r.lastActiveAt,
      createdAt: r.createdAt ?? null,
      aiTier: r.aiTier ?? null,
      aiEngine: r.engine || DEFAULT_ENGINE,
      pausedBy: r.pausedBy ?? null,
      themeName: skuOfRoom(r.id),
    };
  });
  res.json({ rooms });
});

// 全局公告：读取（供大厅）与编辑（仅 admin）。
router.get('/announcement', (req, res) => {
  const row = db.prepare('SELECT content, updated_at FROM announcement WHERE id = 1').get();
  res.json({ content: row?.content || '', updated_at: row?.updated_at || null });
});

router.put('/announcement', (req, res) => {
  const content = String(req.body?.content ?? '').trim().slice(0, 500);
  let prev = null;
  try { prev = db.prepare('SELECT content FROM announcement WHERE id = 1').get(); } catch {}
  db.prepare(
    `INSERT INTO announcement (id, content, updated_by, updated_at)
     VALUES (1, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET content=excluded.content, updated_by=excluded.updated_by, updated_at=datetime('now')`
  ).run(content, req.uid);
  audit(req.uid, 'set_announcement', 1, {
    before: prev?.content ? prev.content.slice(0, 80) : null,
    after: content ? content.slice(0, 80) : null,
    ip: clientIP(req),
  });
  res.json({ ok: true, content });
});

// ── 增长统计 ──────────────────────────────────────────────────────
// 口径：默认排除 is_test=1 的测试号；账号维度用 uid，设备维度用 did(muse_did)。
// 所有数字只出聚合，不返回个人明细。
function dayStart(daysAgo) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - daysAgo);
  return d.getTime();
}

function parseTs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (!s) return null;
  // SQLite datetime('now') 存 UTC 'YYYY-MM-DD HH:MM:SS'，补 Z 避免按本地时区误读
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/.test(s) ? s.replace(' ', 'T') + 'Z' : s;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

// 对局聚合：时间用 started_at/ended_at 的 ISO 字符串 Date.parse，对齐 dayStart 本地日界。
// 排除 is_test=1 用户参与的对局；completionRate=ended_at 非空数/total，humanShare=有真人参与的局数/total。
function computeMatches(d0, d7, d30) {
  const out = {
    total: 0, today: 0, d7: 0, d30: 0, completedToday: 0, completedD7: 0,
    avgDurationSec: 0, completionRate: 0, humanShare: 0, passedSessions: 0,
    jiulingGranted: 0, jiulingSpent: 0, jiulingBalance: 0,
  };
  const dayEnd = d0 + 86400000;
  try {
    const testSet = new Set();
    const humanSet = new Set();
    try {
      for (const r of db.prepare(
        `SELECT DISTINCT mp.match_id FROM match_players mp JOIN users u ON u.id = mp.user_id WHERE u.is_test = 1`
      ).all()) testSet.add(r.match_id);
      for (const r of db.prepare(
        `SELECT DISTINCT mp.match_id FROM match_players mp JOIN users u ON u.id = mp.user_id WHERE u.is_test = 0`
      ).all()) humanSet.add(r.match_id);
    } catch (e) {
      console.error('[admin] matches 参与方查询失败', e.message);
    }
    let completed = 0, totalDurMs = 0, humans = 0;
    for (const m of db.prepare('SELECT id, started_at, ended_at FROM matches').all()) {
      if (testSet.has(m.id)) continue;
      out.total++;
      const st = parseTs(m.started_at);
      const en = parseTs(m.ended_at);
      const todayStart = st !== null && st >= d0 && st < dayEnd;
      if (todayStart) out.today++;
      if (st !== null && st >= d7 && st < dayEnd) out.d7++;
      if (st !== null && st >= d30 && st < dayEnd) out.d30++;
      if (en !== null) {
        completed++;
        if (todayStart) out.completedToday++;
        if (st !== null && st >= d7 && st < dayEnd) out.completedD7++;
        if (st !== null && en >= st) totalDurMs += en - st;
      }
      if (humanSet.has(m.id)) humans++;
    }
    out.avgDurationSec = completed ? Math.round(totalDurMs / completed / 1000 * 10) / 10 : 0;
    out.completionRate = out.total ? Math.round(completed / out.total * 10000) / 10000 : 0;
    out.humanShare = out.total ? Math.round(humans / out.total * 10000) / 10000 : 0;
  } catch (e) {
    console.error('[admin] matches 统计失败', e.message);
  }
  try { out.passedSessions = db.prepare('SELECT COUNT(*) n FROM match_sessions WHERE passed = 1').get().n; } catch {}
  // 无酒令分流水表：无法核算精确发放/消耗，jiulingGranted/jiulingSpent 固定为 0（不编造估算）；
  // jiulingBalance 为排除 is_test=1 后的确定性余额快照 SUM(users.jiuling)。
  try { out.jiulingBalance = db.prepare('SELECT COALESCE(SUM(jiuling), 0) n FROM users WHERE is_test = 0').get().n; } catch {}
  return out;
}

// 漏斗口径对齐 scripts/report-funnel.mjs 五步 + D1，排除 is_test=1；
// 启动步取 events + activity_log 的 app_launch 去重（有 uid 按 uid，匿名按 did）。
function computeFunnel() {
  const out = { launch: 0, users: 0, firstStart: 0, firstDone: 0, firstWin: 0, d1: 0, coverageOk: false };
  const q = (sql, ...args) => db.prepare(sql).get(...args);
  try {
    const uids = new Set();
    const dids = new Set();
    try {
      for (const r of db.prepare(
        `SELECT e.uid, e.did FROM events e
         WHERE e.event = 'app_launch'
           AND (e.uid IS NULL OR e.uid NOT IN (SELECT id FROM users WHERE is_test = 1))`
      ).all()) {
        if (r.uid !== null && r.uid !== undefined) uids.add(r.uid);
        else if (r.did) dids.add(r.did);
      }
    } catch {}
    try {
      for (const r of db.prepare(
        `SELECT a.actor_id, a.did FROM activity_log a
         WHERE a.action = 'app_launch'
           AND (a.actor_id IS NULL OR a.actor_id NOT IN (SELECT id FROM users WHERE is_test = 1))`
      ).all()) {
        if (r.actor_id !== null && r.actor_id !== undefined) uids.add(r.actor_id);
        else if (r.did) dids.add(r.did);
      }
    } catch {}
    // 匿名 did 若已绑定账号（含测试号），不重复计入：已绑非测试账号的由 uid 维代表，
    // 仅绑测试账号的按排除 is_test=1 口径剔除。
    if (dids.size) {
      try {
        const known = new Set();
        for (const r of db.prepare(
          `SELECT DISTINCT ud.did FROM user_devices ud JOIN users u ON u.id = ud.uid WHERE ud.did IS NOT NULL`
        ).all()) known.add(r.did);
        for (const did of dids) if (!known.has(did)) out.launch++;
      } catch {
        out.launch += dids.size;
      }
    }
    out.launch += uids.size;
    out.users = q('SELECT COUNT(*) n FROM users WHERE is_test = 0').n;
    out.firstStart = q(
      `SELECT COUNT(DISTINCT mp.user_id) n FROM match_players mp
       JOIN matches m ON m.id = mp.match_id JOIN users u ON u.id = mp.user_id
       WHERE mp.user_id IS NOT NULL AND u.is_test = 0 AND m.started_at IS NOT NULL`
    ).n;
    out.firstDone = q(
      `SELECT COUNT(DISTINCT mp.user_id) n FROM match_players mp
       JOIN matches m ON m.id = mp.match_id JOIN users u ON u.id = mp.user_id
       WHERE mp.user_id IS NOT NULL AND u.is_test = 0 AND m.ended_at IS NOT NULL`
    ).n;
    out.firstWin = q(
      `SELECT COUNT(DISTINCT mp.user_id) n FROM match_players mp
       JOIN users u ON u.id = mp.user_id
       WHERE mp.user_id IS NOT NULL AND u.is_test = 0 AND mp.is_winner = 1`
    ).n;
    // D1：last_login - created_at ≥ 1 自然日（与 report-funnel.mjs 一致）
    out.d1 = q(
      `SELECT COUNT(*) n FROM users
       WHERE is_test = 0 AND last_login IS NOT NULL AND created_at IS NOT NULL
         AND julianday(last_login) - julianday(created_at) >= 1`
    ).n;
    out.coverageOk = out.launch >= out.users;
  } catch (e) {
    console.error('[admin] funnel 统计失败', e.message);
  }
  return out;
}

router.get('/stats', (req, res) => {
  const q = (sql, ...args) => db.prepare(sql).get(...args);
  const d0 = dayStart(0), d7 = dayStart(6), d30 = dayStart(29);
  // 新增账号（按创建日；SQLite 存的是 UTC 'YYYY-MM-DD HH:MM:SS'，用 date() 比较）
  const newUsers = (since) => q(
    `SELECT COUNT(*) n FROM users WHERE is_test=0 AND created_at >= datetime(?, 'unixepoch')`,
    Math.floor(since / 1000)
  ).n;
  // 新增设备：login_log 里首次出现的 did（排除测试号快照）
  const newDevices = (since) => q(
    `SELECT COUNT(DISTINCT did) n FROM login_log
     WHERE is_test=0 AND did IS NOT NULL AND ts>=?
       AND did NOT IN (SELECT DISTINCT did FROM login_log WHERE ts<? AND did IS NOT NULL)`,
    since, since
  ).n;
  // 活跃账号 / 活跃设备（去重）
  const activeUsers = (since) => q(
    'SELECT COUNT(DISTINCT uid) n FROM login_log WHERE is_test=0 AND ts>=?', since
  ).n;
  const activeDevices = (since) => q(
    'SELECT COUNT(DISTINCT did) n FROM login_log WHERE is_test=0 AND ts>=? AND did IS NOT NULL', since
  ).n;
  // 按日曲线（最近 30 天）：新增账号 + 活跃账号 + 活跃设备
  const since30s = Math.floor(d30 / 1000);
  const rows = db.prepare(
    `SELECT date(created_at) d, COUNT(*) n FROM users
     WHERE is_test=0 AND created_at >= datetime(?, 'unixepoch') GROUP BY d ORDER BY d`
  ).all(since30s);
  const byDay = {};
  for (const r of rows) byDay[r.d] = { newUsers: r.n, activeUsers: 0, activeDevices: 0 };
  for (const r of db.prepare(
    `SELECT date(ts/1000, 'unixepoch') d, COUNT(DISTINCT uid) u, COUNT(DISTINCT did) dv
     FROM login_log WHERE is_test=0 AND ts>=? GROUP BY d ORDER BY d`
  ).all(d30)) {
    byDay[r.d] = byDay[r.d] || { newUsers: 0, activeUsers: 0, activeDevices: 0 };
    byDay[r.d].activeUsers = r.u;
    byDay[r.d].activeDevices = r.dv;
  }
  res.json({
    totals: {
      users: q('SELECT COUNT(*) n FROM users WHERE is_test=0').n,
      testUsers: q('SELECT COUNT(*) n FROM users WHERE is_test=1').n,
      devices: q('SELECT COUNT(DISTINCT did) n FROM login_log WHERE did IS NOT NULL').n,
      logins: q('SELECT COUNT(*) n FROM login_log').n,
    },
    today: { newUsers: newUsers(d0), newDevices: newDevices(d0), activeUsers: activeUsers(d0), activeDevices: activeDevices(d0) },
    d7: { newUsers: newUsers(d7), newDevices: newDevices(d7), activeUsers: activeUsers(d7), activeDevices: activeDevices(d7) },
    d30: { newUsers: newUsers(d30), newDevices: newDevices(d30), activeUsers: activeUsers(d30), activeDevices: activeDevices(d30) },
    byDay: Object.keys(byDay).sort().map((d) => ({ day: d, ...byDay[d] })),
    matches: computeMatches(d0, d7, d30),
    funnel: computeFunnel(),
  });
});

// 登录记录：分页 + 按 uid/did 过滤，默认不显示测试号（?all=1 含测试号，供审计）。
router.get('/logins', (req, res) => {
  const q = String(req.query.q || '').trim();
  const all = req.query.all === '1';
  const limit = limitOf(req.query.limit, 50);
  const offset = offsetOf(req.query.offset);
  const cond = [all ? '1=1' : 'l.is_test=0'];
  const args = [];
  if (/^\d+$/.test(q)) { cond.push('l.uid = ?'); args.push(Number(q)); }
  else if (q) { cond.push('(l.did LIKE ? OR l.ip LIKE ? OR l.browser LIKE ?)'); const like = `%${q}%`; args.push(like, like, like); }
  const where = cond.join(' AND ');
  const rows = db.prepare(
    `SELECT l.*, u.nickname, u.username FROM login_log l
     LEFT JOIN users u ON u.id=l.uid WHERE ${where}
     ORDER BY l.id DESC LIMIT ? OFFSET ?`
  ).all(...args, limit, offset);
  const total = db.prepare(`SELECT COUNT(*) n FROM login_log l WHERE ${where}`).get(...args).n;
  res.json({ logins: rows, total, limit, offset });
});

// 账号↔设备映射：一台设备登录过哪些账号、一个账号用过哪些设备。
router.get('/devices', (req, res) => {
  const q = String(req.query.q || '').trim();
  const args = [];
  const where = q ? 'WHERE d.did LIKE ? OR d.browser LIKE ? OR u.nickname LIKE ?' : '';
  if (q) { const like = `%${q}%`; args.push(like, like, like); }
  const limit = limitOf(req.query.limit, 200);
  const offset = offsetOf(req.query.offset);
  let rows;
  let total;
  try {
    rows = db.prepare(
      `SELECT d.*, u.nickname, u.username,
              (SELECT COUNT(DISTINCT ud2.uid) FROM user_devices ud2 WHERE ud2.did = d.did) AS account_count
       FROM user_devices d
       LEFT JOIN users u ON u.id=d.uid ${where}
       ORDER BY d.last_seen DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
    total = db.prepare(
      `SELECT COUNT(*) n FROM user_devices d LEFT JOIN users u ON u.id=d.uid ${where}`
    ).get(...args).n;
  } catch (e) {
    console.error('[admin] devices 扩展字段查询失败，退回基础字段', e.message);
    rows = db.prepare(
      `SELECT d.*, u.nickname, u.username FROM user_devices d
       LEFT JOIN users u ON u.id=d.uid ${where}
       ORDER BY d.last_seen DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
    total = db.prepare(
      `SELECT COUNT(*) n FROM user_devices d LEFT JOIN users u ON u.id=d.uid ${where}`
    ).get(...args).n;
  }
  res.json({ devices: rows, total, limit, offset });
});

// 统一活动日志：分类筛选 / 动作 / 时间 / 搜索 / 分页。
const ACTIVITY_CATEGORIES = {
  account: [
    'user_register', 'guest_create', 'guest_claim', 'login_failed', 'login_banned',
    'nickname_change', 'avatar_change', 'password_change', 'email_bind',
    'email_code_send', 'email_code_verify_failed', 'password_reset',
    'session_kick', 'account_delete',
  ],
  match: ['session_pass', 'jiuling_settle'],
  system: ['orphan_match_cleanup', 'room_sweep', 'app_launch'],
};
function categoryCondition(category) {
  if (category === 'room') return { sql: `substr(a.action, 1, 5) = 'room_'`, args: [] };
  if (category === 'match') {
    return { sql: `(substr(a.action, 1, 6) = 'match_' OR a.action IN (?, ?))`, args: [...ACTIVITY_CATEGORIES.match] };
  }
  const list = ACTIVITY_CATEGORIES[category];
  if (list) return { sql: `a.action IN (${list.map(() => '?').join(',')})`, args: [...list] };
  return null;
}
router.get('/activity', (req, res) => {
  const query = req.query;
  const limit = limitOf(query.limit, 50);
  const offset = offsetOf(query.offset);
  const cond = [];
  const args = [];
  const q = String(query.q || '').trim();
  if (q) {
    cond.push('(a.action LIKE ? OR a.target_id LIKE ? OR a.detail LIKE ? OR u.nickname LIKE ? OR a.ip LIKE ? OR a.did LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like, like, like, like);
  }
  if (query.action) { cond.push('a.action = ?'); args.push(String(query.action)); }
  if (query.category) {
    const c = categoryCondition(String(query.category));
    if (c) { cond.push(c.sql); args.push(...c.args); }
  }
  addTimeFilter(cond, args, query, 'a.ts');
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  let activities = [];
  let total = 0;
  try {
    activities = db.prepare(
      `SELECT a.*, u.nickname AS actor_name FROM activity_log a
       LEFT JOIN users u ON u.id = a.actor_id
       ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
    total = db.prepare(
      `SELECT COUNT(*) n FROM activity_log a LEFT JOIN users u ON u.id = a.actor_id ${where}`
    ).get(...args).n;
  } catch (e) {
    console.error('[admin] activity 查询失败', e.message);
  }
  res.json({ activities, total, limit, offset, actions: distinctActions('activity_log') });
});

// 审计日志：保留原字段与不传 limit 时 LIMIT 200 的默认行为，新增筛选/分页。
router.get('/audit', (req, res) => {
  const query = req.query;
  // 旧调用方不传 limit 时仍取最近 200 条；显式传 limit 则钳制到 1..200
  const limit = query.limit === undefined || query.limit === null || query.limit === '' ? 200 : limitOf(query.limit, 200);
  const offset = offsetOf(query.offset);
  const cond = [];
  const args = [];
  const q = String(query.q || '').trim();
  if (q) {
    cond.push('(a.action LIKE ? OR u.nickname LIKE ? OR t.nickname LIKE ? OR a.detail LIKE ?)');
    const like = `%${q}%`;
    args.push(like, like, like, like);
  }
  if (query.action) { cond.push('a.action = ?'); args.push(String(query.action)); }
  addTimeFilter(cond, args, query, 'a.ts');
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  let auditRows = [];
  let total = 0;
  try {
    auditRows = db.prepare(
      `SELECT a.id, a.admin_id, a.action, a.target_id, a.detail, a.ts,
              u.nickname AS admin_name, t.nickname AS target_name
       FROM admin_audit a
       LEFT JOIN users u ON u.id = a.admin_id
       LEFT JOIN users t ON t.id = a.target_id
       ${where} ORDER BY a.id DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
    total = db.prepare(
      `SELECT COUNT(*) n FROM admin_audit a
       LEFT JOIN users u ON u.id = a.admin_id
       LEFT JOIN users t ON t.id = a.target_id ${where}`
    ).get(...args).n;
  } catch (e) {
    console.error('[admin] audit 查询失败', e.message);
  }
  res.json({ audit: auditRows, total, limit, offset, actions: distinctActions('admin_audit') });
});

// 埋点事件：按事件名/时间筛选 + 分页，返回 e.* + 昵称。
router.get('/events', (req, res) => {
  const query = req.query;
  const limit = limitOf(query.limit, 200);
  const offset = offsetOf(query.offset);
  const cond = [];
  const args = [];
  if (query.event) { cond.push('e.event = ?'); args.push(String(query.event)); }
  addTimeFilter(cond, args, query, 'e.ts');
  const where = cond.length ? `WHERE ${cond.join(' AND ')}` : '';
  let events = [];
  let total = 0;
  try {
    events = db.prepare(
      `SELECT e.*, u.nickname FROM events e
       LEFT JOIN users u ON u.id = e.uid
       ${where} ORDER BY e.id DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
    total = db.prepare(`SELECT COUNT(*) n FROM events e ${where}`).get(...args).n;
  } catch (e) {
    console.error('[admin] events 查询失败', e.message);
  }
  res.json({ events, total, limit, offset });
});

// 维护日志只读代理：Joplin 公开分享页禁 iframe 且 CORS 仅放行 joplinapp.org，
// 由服务端代取并只提取 #rendered-md 正文 HTML（去属性/脚本，保留标题与代码块结构），
// 前端同源读取后按后台主题渲染（仅管理员可用）。
const MAINT_LOG_URL = 'https://joplin.qingxd.com/shares/5nTybg3gWQwNIKrg2746jy';
function sanitizeMaintHtml(html) {
  const start = html.indexOf('<div id="rendered-md">');
  if (start < 0) return '';
  const from = start + '<div id="rendered-md">'.length;
  const end = html.indexOf('\n</div>\n\t\t</div>', from);
  let frag = end >= 0 ? html.slice(from, end) : html.slice(from);
  // 剔除脚本、样式与交互控件整块
  frag = frag.replace(/<\s*(script|style|iframe|object|embed|form|button|input)[^>]*>[\s\S]*?<\/\s*\1\s*>/gi, '');
  // 仅保留少量语义标签与 class，剥离全部其他属性（含事件、链接、资源 ID）
  const KEEP = new Set(['H1','H2','H3','H4','H5','H6','P','UL','OL','LI','BLOCKQUOTE','PRE','CODE','STRONG','EM','B','I','HR','BR','A','TABLE','THEAD','TBODY','TR','TH','TD','SPAN']);
  return frag.replace(/<\/?([a-zA-Z0-9]+)([^>]*)>/g, (m, tag, attrs) => {
    const t = tag.toUpperCase();
    if (!KEEP.has(t)) return '';
    if (m.startsWith('</')) return '</' + t.toLowerCase() + '>';
    if (t === 'BR') return '<br>';
    if (t === 'HR') return '<hr>';
    const cls = attrs.match(/class="([^"]*)"/);
    const keepClass = cls && /inline-code|language-|hljs/.test(cls[1]) ? ' class="' + cls[1].replace(/"/g, '') + '"' : '';
    return '<' + t.toLowerCase() + keepClass + '>';
  });
}
router.get('/maintenance-log', async (req, res) => {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let r;
    try {
      r = await fetch(MAINT_LOG_URL, { signal: controller.signal, headers: { 'User-Agent': 'muse-games-admin/1.0' } });
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) return res.status(502).json({ error: '维护日志源站返回 ' + r.status });
    const html = await r.text();
    const body = sanitizeMaintHtml(html);
    if (!body) return res.status(502).json({ error: '维护日志正文为空' });
    res.json({ html: body, url: MAINT_LOG_URL, updatedAt: Date.now() });
  } catch (e) {
    res.status(502).json({ error: '维护日志拉取失败：' + (e.message || '网络错误') });
  }
});

export default router;
