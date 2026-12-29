// 邮箱认证：邮箱注册、邮箱登录、绑定邮箱、忘记密码
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import db from './db.js';
import { sendCode, verifyCode, validEmail, isDevMode } from './email.js';
import { SECRET, makeSessionId, recordSession } from './auth.js';
import { logLogin } from './device.js';
import { validateNickname, validateUsername } from './validation.js';
import { recordActivity } from './activity.js';

const router = express.Router();

function issueToken(user, req, source) {
  const sid = makeSessionId();
  recordSession(user.id, sid, req);
  logLogin(req, user.id, source);
  const token = jwt.sign({ uid: user.id, username: user.username, sid }, SECRET, { expiresIn: '30d' });
  return { token, user: { id: user.id, username: user.username, nickname: user.nickname, avatar: user.avatar ?? '0' } };
}

// 发验证码（统一入口，purpose 由调用方指定，服务端二次校验用途合法性）
router.post('/send-code', async (req, res) => {
  const email = req.body?.email;
  const purpose = req.body?.purpose;
  const r = await sendCode(email, purpose);
  if (!r.ok) return res.status(400).json({ error: r.error });
  const out = { ok: true, devMode: isDevMode() };
  // 开发模式把验证码回给前端，方便没有 SMTP 时也能测通全流程
  if (isDevMode() && r.devCode) out.devCode = r.devCode;
  recordActivity('email_code_send', {
    detail: { purpose },
    req,
  });
  res.json(out);
});

// 邮箱注册：验证码 + 用户名 + 密码
router.post('/register', async (req, res) => {
  const { email, code, username, password, nickname } = req.body || {};
  const addr = validEmail(email);
  if (!addr) return res.status(400).json({ error: '邮箱格式不正确' });
  const nameCheck = validateUsername(username);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });
  const uname = nameCheck.value;
  if (!password || String(password).length < 6) return res.status(400).json({ error: '密码至少 6 位' });
  // nickname 可选，但一旦提供就走字符白名单（原来 nickname 完全没校验）
  let finalNickname = uname;
  if (nickname !== undefined && nickname !== null && String(nickname) !== '') {
    const nickCheck = validateNickname(nickname);
    if (!nickCheck.ok) return res.status(400).json({ error: nickCheck.error });
    finalNickname = nickCheck.value;
  }

  const v = await verifyCode(addr, 'bind', code);
  if (!v.ok) return res.status(400).json({ error: v.error });

  if (db.prepare('SELECT id FROM users WHERE username = ?').get(uname)) {
    return res.status(409).json({ error: '用户名已被占用' });
  }
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(addr)) {
    return res.status(409).json({ error: '该邮箱已注册，请直接登录' });
  }

  const hash = await bcrypt.hash(String(password), 10);
  const info = db
    .prepare('INSERT INTO users (username, password_hash, nickname, email) VALUES (?,?,?,?)')
    .run(uname, hash, finalNickname, addr);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
  recordActivity('user_register', {
    actorType: 'user',
    actorId: user.id,
    targetType: 'user',
    targetId: String(user.id),
    detail: { method: 'email' },
    req,
  });
  res.json(issueToken(user, req, 'email_register'));
});

// 邮箱登录：邮箱 + 验证码（免密登录）
router.post('/login', async (req, res) => {
  const { email, code } = req.body || {};
  const addr = validEmail(email);
  if (!addr) return res.status(400).json({ error: '邮箱格式不正确' });

  const v = await verifyCode(addr, 'login', code);
  if (!v.ok) {
    recordActivity('login_failed', {
      detail: { method: 'email', reason: 'bad_code' },
      req,
    });
    return res.status(400).json({ error: v.error });
  }

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(addr);
  if (!user) {
    recordActivity('login_failed', {
      detail: { method: 'email', reason: 'no_user' },
      req,
    });
    return res.status(404).json({ error: '该邮箱尚未注册' });
  }
  if (Number(user.banned) === 1) {
    recordActivity('login_banned', {
      actorType: 'user',
      actorId: user.id,
      detail: { method: 'email', reason: 'banned' },
      req,
    });
    return res.status(403).json({ error: '账号已被封禁，请联系管理员' });
  }
  db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").run(user.id);
  res.json(issueToken(user, req, 'email'));
});

// 绑定邮箱（已登录用户，把邮箱绑到当前账号）
router.post('/bind', async (req, res) => {
  const { email, code } = req.body || {};
  const addr = validEmail(email);
  if (!addr) return res.status(400).json({ error: '邮箱格式不正确' });
  // 复用 requireAuth 的逻辑：这里手工解析（避免在路由里塞中间件的复杂）
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  if (!token) return res.status(401).json({ error: '未登录' });
  let payload;
  try { payload = jwt.verify(token, SECRET); } catch { return res.status(401).json({ error: '登录已过期' }); }

  const v = await verifyCode(addr, 'bind', code);
  if (!v.ok) {
    recordActivity('email_code_verify_failed', {
      actorType: 'user',
      actorId: payload.uid,
      detail: { purpose: 'bind', reason: v.reason },
      req,
    });
    return res.status(400).json({ error: v.error });
  }

  const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(addr);
  if (owner && Number(owner.id) !== Number(payload.uid)) {
    return res.status(409).json({ error: '该邮箱已绑定其他账号' });
  }
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(addr, payload.uid);
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(payload.uid);
  recordActivity('email_bind', {
    actorType: 'user',
    actorId: payload.uid,
    detail: { method: 'email-auth' },
    req,
  });
  res.json({ ok: true, email: user.email });
});

// 忘记密码：验证码 + 新密码
router.post('/reset-password', async (req, res) => {
  const { email, code, newPassword } = req.body || {};
  const addr = validEmail(email);
  if (!addr) return res.status(400).json({ error: '邮箱格式不正确' });
  if (!newPassword || String(newPassword).length < 6) {
    return res.status(400).json({ error: '新密码至少 6 位' });
  }
  const v = await verifyCode(addr, 'reset', code);
  if (!v.ok) {
    recordActivity('email_code_verify_failed', {
      detail: { purpose: 'reset', reason: v.reason },
      req,
    });
    return res.status(400).json({ error: v.error });
  }

  const user = db.prepare('SELECT id FROM users WHERE email = ?').get(addr);
  if (!user) return res.status(404).json({ error: '该邮箱尚未注册' });
  const hash = await bcrypt.hash(String(newPassword), 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
  // 改密码后踢掉所有会话（包括可能正在进行的登录）
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  recordActivity('password_reset', {
    actorType: 'user',
    actorId: user.id,
    targetType: 'user',
    targetId: String(user.id),
    detail: { method: 'email' },
    req,
  });
  res.json({ ok: true });
});

export default router;
