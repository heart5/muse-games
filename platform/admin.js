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
  res.json({
    uid: req.uid,
    owner: isOwner(req.uid),
    admin: isAdmin(req.uid),
  });
});

// 玩家列表：脱敏（不返回 password_hash / email）。
router.get('/players', (req, res) => {
  const q = String(req.query.q || '').trim();
  const like = `%${q}%`;
  const rows = db.prepare(
    `SELECT id, username, nickname, avatar, role, banned, is_guest, created_at, last_login
     FROM users
     WHERE ? = '' OR username LIKE ? OR nickname LIKE ? OR id = ?
     ORDER BY id LIMIT 200`
  ).all(q, like, like, /^\d+$/.test(q) ? Number(q) : -1);
  res.json({
    players: rows.map((r) => ({ ...r, owner: isOwner(r.id), banned: !!r.banned })),
  });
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
  const rooms = [...lobby.rooms.values()].map((r) => ({
    id: r.id,
    status: r.status,
    level: r.level,
    roundNo: r.roundNo,
    hostId: r.hostId,
    humans: r.seats.filter((s) => s && !s.isAI).length,
    occupied: r.seats.filter(Boolean).length,
    pausedAt: r.pausedAt ?? null,
    lastActiveAt: r.lastActiveAt,
  }));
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
