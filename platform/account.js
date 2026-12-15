// 账户中心：资料、密码、头像、战绩、登录设备、注销
import express from 'express';
import bcrypt from 'bcryptjs';
import db from './db.js';
import { requireAuth } from './auth.js';
import { verifyCode } from './email.js';
import { validateNickname } from './validation.js';

const router = express.Router();

// 预设头像：用编号存，前端映射成图形，避免文件上传与存储成本
export const AVATARS = [
  '🀄', '🎴', '♠️', '♥️', '♣️', '♦️',
  '🐯', '🦊', '🐼', '🦁', '🐲', '🦅',
  '🌰', '🍀', '⭐', '🔥',
];

// 头像索引 → 表情字符；没选过或越界就退回首项
export function avatarChar(v) {
  const i = Number(v);
  return AVATARS[Number.isInteger(i) && i >= 0 && i < AVATARS.length ? i : 0];
}

function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    avatar: row.avatar ?? '0',
    email: row.email ?? null,
    is_guest: row.is_guest ? 1 : 0,
    createdAt: row.created_at,
    lastLogin: row.last_login,
  };
}

// 当前用户完整信息
router.get('/me', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  if (!row) return res.status(404).json({ error: '用户不存在' });
  res.json({ user: publicUser(row), avatars: AVATARS });
});

// 改昵称
router.patch('/me/nickname', requireAuth, (req, res) => {
  const check = validateNickname(req.body?.nickname);
  if (!check.ok) return res.status(400).json({ error: check.error });
  db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(check.value, req.uid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  res.json({ ok: true, user: publicUser(row) });
});

// 改头像
router.patch('/me/avatar', requireAuth, (req, res) => {
  const idx = String(req.body?.avatar ?? '');
  const n = Number(idx);
  if (!Number.isInteger(n) || n < 0 || n >= AVATARS.length) {
    return res.status(400).json({ error: '头像编号无效' });
  }
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(String(n), req.uid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  res.json({ ok: true, user: publicUser(row) });
});

// 改密码：必须验证旧密码，改完踢掉其他设备
router.patch('/me/password', requireAuth, async (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: '新密码至少 6 位' });
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  if (!row) return res.status(404).json({ error: '用户不存在' });
  const ok = await bcrypt.compare(String(oldPassword || ''), row.password_hash);
  if (!ok) return res.status(401).json({ error: '原密码不正确' });

  const hash = await bcrypt.hash(String(newPassword), 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.uid);
  // 只保留当前会话，其他设备全部失效（改密码的常见预期）
  const cur = req.sessionId;
  if (cur) {
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.uid, cur);
  } else {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.uid);
  }
  res.json({ ok: true });
});

// 绑定邮箱（已登录）
router.post('/me/email', requireAuth, async (req, res) => {
  const { email, code } = req.body || {};
  const addr = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) {
    return res.status(400).json({ error: '邮箱格式不正确' });
  }
  const v = await verifyCode(addr, 'bind', code);
  if (!v.ok) return res.status(400).json({ error: v.error });
  const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(addr);
  if (owner && Number(owner.id) !== Number(req.uid)) {
    return res.status(409).json({ error: '该邮箱已绑定其他账号' });
  }
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(addr, req.uid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  res.json({ ok: true, user: publicUser(row) });
});

// 我的战绩
router.get('/me/stats', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT mp.finish_rank, mp.is_winner, m.ended_at
       FROM match_players mp
       JOIN matches m ON m.id = mp.match_id
       WHERE mp.user_id = ? AND m.ended_at IS NOT NULL
       ORDER BY m.id DESC`
    )
    .all(req.uid);

  const total = rows.length;
  const wins = rows.filter((r) => Number(r.finish_rank) === 1).length;
  const top2 = rows.filter((r) => Number(r.finish_rank) <= 2).length;
  const ranks = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const r of rows) {
    const k = Number(r.finish_rank);
    if (ranks[k] !== undefined) ranks[k] += 1;
  }

  // 最近 10 局
  const recent = rows.slice(0, 10).map((r, i) => ({
    idx: i + 1,
    rank: Number(r.finish_rank),
    endedAt: r.ended_at,
  }));

  res.json({
    total,
    wins,
    top2,
    winRate: total ? Math.round((wins / total) * 100) : 0,
    top2Rate: total ? Math.round((top2 / total) * 100) : 0,
    ranks,
    recent,
  });
});

// 登录设备
router.get('/me/sessions', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM sessions WHERE user_id = ? ORDER BY last_seen DESC')
    .all(req.uid);
  res.json({
    sessions: rows.map((r) => ({
      id: r.id,
      device: r.device || '未知设备',
      ip: r.ip || '',
      createdAt: r.created_at,
      lastSeen: r.last_seen,
      current: r.id === req.sessionId,
    })),
  });
});

// 踢掉指定设备
router.delete('/me/sessions/:id', requireAuth, (req, res) => {
  const sid = req.params.id;
  const row = db.prepare('SELECT * FROM sessions WHERE id = ? AND user_id = ?').get(sid, req.uid);
  if (!row) return res.status(404).json({ error: '设备不存在' });
  if (sid === req.sessionId) return res.status(400).json({ error: '不能踢掉当前设备' });
  db.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
  res.json({ ok: true });
});

// 注销账号：验证密码 + 输入用户名确认，删除全部数据
router.delete('/me', requireAuth, async (req, res) => {
  const { password, confirm } = req.body || {};
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  if (!row) return res.status(404).json({ error: '用户不存在' });
  if (String(confirm || '') !== row.username) {
    return res.status(400).json({ error: '请输入用户名以确认注销' });
  }
  const ok = await bcrypt.compare(String(password || ''), row.password_hash);
  if (!ok) return res.status(401).json({ error: '密码不正确' });

  // 关联数据：战绩保留但匿名化（历史记录属于对局，不宜因一人注销而消失）
  const tx = db.transaction?.(() => {});
  const run = () => {
    db.prepare('UPDATE match_players SET user_id = NULL, display_name = ? WHERE user_id = ?')
      .run('已注销玩家', req.uid);
    db.prepare('DELETE FROM rankings WHERE user_id = ?').run(req.uid);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.uid);
    db.prepare('DELETE FROM users WHERE id = ?').run(req.uid);
  };
  if (typeof tx === 'function') tx(run);
  else run();
  res.json({ ok: true });
});

export default router;
