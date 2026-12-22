// 管理员 API：仅 owner(env ADMIN_IDS) 与 admin(role=admin) 可用。
// 所有接口挂 requireAuth + requireAdmin；身份每次从 env/DB 现读，不信前端自报。
import express from 'express';
import db from './db.js';
import { requireAuth, requireAdmin, isOwner, isAdmin, isBanned } from './auth.js';
import { lobby } from './ws.js';

const router = express.Router();
router.use(requireAuth, requireAdmin);

function audit(adminId, action, targetId, detail) {
  try {
    db.prepare('INSERT INTO admin_audit (admin_id, action, target_id, detail, ts) VALUES (?,?,?,?,?)')
      .run(adminId, action, targetId ?? null, detail ?? null, Date.now());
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

// 玩家列表：脱敏（不返回 password_hash / email）。
router.get('/players', (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const rows = db.prepare(
    `SELECT id, username, nickname, avatar, role, banned, is_guest, is_test, created_at, last_login
     FROM users
     WHERE ? = '' OR username LIKE ? OR nickname LIKE ? OR id = ?
     ORDER BY id LIMIT 200`
  ).all(q, like, like, /^\d+$/.test(q) ? Number(q) : -1);
  res.json({
    players: rows.map((r) => ({ ...r, owner: isOwner(r.id), banned: !!r.banned, is_test: !!r.is_test })),
  });
});

// 标记/取消测试号：仅 owner 可操作。统计与玩家列表默认排除，登录记录保留全量供审计。
router.post('/mark-test', (req, res) => {
  if (!isOwner(req.uid)) return res.status(403).json({ error: '只有 owner 能标记测试号' });
  const targetId = Number(req.body?.userId);
  const val = req.body?.isTest ? 1 : 0;
  if (!Number.isInteger(targetId) || targetId <= 0) return res.status(400).json({ error: '用户 id 无效' });
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: '用户不存在' });
  if (isOwner(targetId)) return res.status(403).json({ error: 'owner 不可标记为测试号' });
  db.prepare('UPDATE users SET is_test = ? WHERE id = ?').run(val, targetId);
  audit(req.uid, val ? 'mark_test' : 'unmark_test', targetId, null);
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
  audit(req.uid, banned ? 'ban' : 'unban', targetId, null);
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
  db.prepare('UPDATE users SET role = ? WHERE id = ?').run(makeAdmin ? 'admin' : 'player', targetId);
  audit(req.uid, makeAdmin ? 'grant_admin' : 'revoke_admin', targetId, null);
  res.json({ ok: true, userId: targetId, role: makeAdmin ? 'admin' : 'player' });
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
  db.prepare(
    `INSERT INTO announcement (id, content, updated_by, updated_at)
     VALUES (1, ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET content=excluded.content, updated_by=excluded.updated_by, updated_at=datetime('now')`
  ).run(content, req.uid);
  audit(req.uid, 'set_announcement', null, content.slice(0, 80));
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
  });
});

// 登录记录：分页 + 按 uid/did 过滤，默认不显示测试号（?all=1 含测试号，供审计）。
router.get('/logins', (req, res) => {
  const q = String(req.query.q || '').trim();
  const all = req.query.all === '1';
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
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
  const rows = db.prepare(
    `SELECT d.*, u.nickname, u.username FROM user_devices d
     LEFT JOIN users u ON u.id=d.uid ${where}
     ORDER BY d.last_seen DESC LIMIT 200`
  ).all(...args);
  res.json({ devices: rows });
});

// 审计日志（最近 200 条）。
router.get('/audit', (req, res) => {
  const rows = db.prepare(
    `SELECT a.id, a.admin_id, a.action, a.target_id, a.detail, a.ts,
            u.nickname AS admin_name, t.nickname AS target_name
     FROM admin_audit a
     LEFT JOIN users u ON u.id = a.admin_id
     LEFT JOIN users t ON t.id = a.target_id
     ORDER BY a.id DESC LIMIT 200`
  ).all();
  res.json({ audit: rows });
});

export default router;
