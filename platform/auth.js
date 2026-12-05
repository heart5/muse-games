import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import db from './db.js';

const router = express.Router();
export const SECRET = process.env.JWT_SECRET || 'muse-games-dev-secret-change-me';

// 会话 id：写进 token，用于「登录设备管理」精确踢人
export function makeSessionId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

// 记录一次登录。device/ip 只做展示，不参与鉴权
export function recordSession(userId, sid, req) {
  try {
    const ua = String(req.headers['user-agent'] || '');
    let device = '未知设备';
    if (/MicroMessenger/i.test(ua)) device = '微信内置浏览器';
    else if (/iPhone|iPad/i.test(ua)) device = 'iOS';
    else if (/Android/i.test(ua)) device = 'Android';
    else if (/Windows/i.test(ua)) device = 'Windows';
    else if (/Macintosh|Mac OS X/i.test(ua)) device = 'macOS';
    else if (/Linux/i.test(ua)) device = 'Linux';
    if (/Mobile/i.test(ua)) device += ' 手机';
    const ip = String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
    db.prepare(
      `INSERT INTO sessions (id, user_id, device, ip) VALUES (?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET last_seen = datetime('now')`
    ).run(sid, userId, device, ip);
  } catch (e) {
    console.error('[auth] 记录会话失败', e.message);
  }
}

export function touchSession(sid) {
  if (!sid) return;
  try {
    db.prepare("UPDATE sessions SET last_seen = datetime('now') WHERE id = ?").run(sid);
  } catch {}
}

// 统一鉴权中间件：解析 token，校验会话是否仍然有效
export function requireAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: '未登录' });
  let payload;
  try {
    payload = jwt.verify(token, SECRET);
  } catch {
    return res.status(401).json({ error: '登录已过期' });
  }
  // 老 token 没有 sid，仍然放行（兼容），新 token 才做会话校验
  if (payload.sid) {
    const sess = db.prepare('SELECT id FROM sessions WHERE id = ? AND user_id = ?').get(payload.sid, payload.uid);
    if (!sess) return res.status(401).json({ error: '登录已在其他设备失效，请重新登录' });
    touchSession(payload.sid);
  }
  req.uid = payload.uid;
  req.sessionId = payload.sid || null;
  next();
}

// 注册
router.post('/register', async (req, res) => {
  const { username, password, nickname } = req.body || {};
  if (!username || username.length < 3 || username.length > 20) {
    return res.status(400).json({ error: '用户名需 3-20 个字符' });
  }
  if (!password || password.length < 6) {
    return res.status(400).json({ error: '密码至少 6 位' });
  }
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (exists) return res.status(409).json({ error: '用户名已被占用' });

  const hash = await bcrypt.hash(password, 10);
  const info = db
    .prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?, ?, ?)')
    .run(username, hash, nickname || username);
  const user = db.prepare('SELECT id, username, nickname, avatar FROM users WHERE id = ?').get(info.lastInsertRowid);
  const sid = makeSessionId();
  recordSession(user.id, sid, req);
  const token = jwt.sign({ uid: user.id, username: user.username, sid }, SECRET, { expiresIn: '30d' });
  res.json({ token, user });
});

// 登录
router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username || '');
  if (!row) return res.status(401).json({ error: '用户名或密码错误' });
  const ok = await bcrypt.compare(password || '', row.password_hash);
  if (!ok) return res.status(401).json({ error: '用户名或密码错误' });

  db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").run(row.id);
  const sid = makeSessionId();
  recordSession(row.id, sid, req);
  const token = jwt.sign({ uid: row.id, username: row.username, sid }, SECRET, { expiresIn: '30d' });
  res.json({
    token,
    user: { id: row.id, username: row.username, nickname: row.nickname, avatar: row.avatar ?? '0' },
  });
});

// 当前用户
router.get('/me', (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: '未登录' });
  try {
    const payload = jwt.verify(token, SECRET);
    const user = db.prepare('SELECT id, username, nickname, avatar FROM users WHERE id = ?').get(payload.uid);
    if (!user) return res.status(401).json({ error: '用户不存在' });
    res.json({ user });
  } catch {
    res.status(401).json({ error: '登录已过期' });
  }
});

export function verifyToken(token) {
  try {
    return jwt.verify(token, SECRET);
  } catch {
    return null;
  }
}

export default router;
