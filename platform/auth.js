import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import db from './db.js';

const router = express.Router();
const SECRET = process.env.JWT_SECRET || 'muse-games-dev-secret-change-me';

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
  const user = db.prepare('SELECT id, username, nickname FROM users WHERE id = ?').get(info.lastInsertRowid);
  const token = jwt.sign({ uid: user.id, username: user.username }, SECRET, { expiresIn: '30d' });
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
  const token = jwt.sign({ uid: row.id, username: row.username }, SECRET, { expiresIn: '30d' });
  res.json({ token, user: { id: row.id, username: row.username, nickname: row.nickname } });
});

// 当前用户
router.get('/me', (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: '未登录' });
  try {
    const payload = jwt.verify(token, SECRET);
    const user = db.prepare('SELECT id, username, nickname FROM users WHERE id = ?').get(payload.uid);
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
