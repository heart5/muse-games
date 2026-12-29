import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import db from './db.js';
import { validateNickname, validateUsername } from './validation.js';
import { dailyLoginReward, getJiuling } from './economy.js';
import { logLogin } from './device.js';
import { recordActivity } from './activity.js';

const router = express.Router();

// 3C-1b：登录入口统一挂每日送分（幂等），并把余额带进响应 user。
function grant(uid, user) {
  if (!user) return user;
  dailyLoginReward(uid);
  return { ...user, jiuling: getJiuling(uid) };
}

// 开发期默认值。生产环境绝不能用它——公开的 secret 等于门户大开。
const DEV_SECRET = 'muse-games-dev-secret-change-me';
export const SECRET = process.env.JWT_SECRET || DEV_SECRET;

// ── 管理员分级 ──────────────────────────────────────────────────
// owner：最高级，写死在 env ADMIN_IDS（逗号分隔的 uid），不可通过 UI/DB 提权或撤销。
// admin：次级，存 users.role='admin'，由 owner 在后台增减。
// 身份每次从 env/DB 现读，绝不信前端自报的 role。
const OWNER_IDS = new Set(
  String(process.env.ADMIN_IDS || '')
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0)
);

export function isOwner(uid) {
  return OWNER_IDS.has(Number(uid));
}

export function isBanned(uid) {
  try {
    const row = db.prepare('SELECT banned FROM users WHERE id = ?').get(uid);
    return !!row && Number(row.banned) === 1;
  } catch {
    return false;
  }
}

export function isAdmin(uid) {
  if (isOwner(uid)) return true;
  try {
    const row = db.prepare('SELECT role FROM users WHERE id = ?').get(uid);
    return !!row && row.role === 'admin' && !isBanned(uid);
  } catch {
    return false;
  }
}

// 管理接口统一鉴权：先登录，再判 admin。挂在每个 /api/admin/* 路由上。
export function requireAdmin(req, res, next) {
  if (!req.uid) return res.status(401).json({ error: '未登录' });
  if (isBanned(req.uid)) return res.status(403).json({ error: '账号已被封禁' });
  if (!isAdmin(req.uid)) return res.status(403).json({ error: '需要管理员权限' });
  next();
}

/**
 * 生产启动校验：NODE_ENV=production 时，secret 必须是显式设置且非默认值的强随机串。
 * 不通过就立即退出，避免「服务看似正常、实际任何人都能签发 token」的静默漏洞。
 * dev/test 环境不触发，方便本地开发。
 */
export function assertProdSecret() {
  if (process.env.NODE_ENV !== 'production') return;
  const s = process.env.JWT_SECRET;
  if (!s) {
    console.error('[auth] 致命：生产环境未设置 JWT_SECRET，拒绝启动。请在 systemd unit 或 EnvironmentFile 中配置强随机 secret。');
    process.exit(1);
  }
  if (s === DEV_SECRET || s.length < 32) {
    console.error('[auth] 致命：生产环境 JWT_SECRET 为默认值或过短（<32 字符），拒绝启动。请用 openssl rand -hex 32 生成。');
    process.exit(1);
  }
}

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
  // 封禁账号即使持有有效 token 也拒绝（与 verifyToken 双保险）
  if (isBanned(payload.uid)) return res.status(403).json({ error: '账号已被封禁' });
  req.uid = payload.uid;
  req.sessionId = payload.sid || null;
  next();
}

// 游客一键试玩：服务端真建账号（is_guest=1），签发与 /register 完全同构的 JWT。
// 游客与正式玩家同池对战、权限一致；转正走 /api/auth/claim。
router.post('/guest', async (req, res) => {
  const randomHex = (n) =>
    Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  // 随机密码：游客无需知晓，但 password_hash NOT NULL 必须有值
  const password = randomHex(24) + Date.now().toString(36);
  const hash = await bcrypt.hash(password, 10);
  // 用户名 guest_ + 8位hex；UNIQUE 冲突重试 ≤5 次
  let info = null;
  for (let i = 0; i < 5 && !info; i++) {
    const username = 'guest_' + randomHex(8);
    try {
      info = db
        .prepare('INSERT INTO users (username, password_hash, nickname, is_guest) VALUES (?, ?, ?, 1)')
        .run(username, hash, '游客' + randomHex(4));
    } catch (e) {
      if (!/UNIQUE/i.test(String(e.message))) {
        console.error('[auth] 游客账号创建失败', e.message);
        return res.status(500).json({ error: '创建游客账号失败，请重试' });
      }
    }
  }
  if (!info) return res.status(500).json({ error: '游客名生成冲突，请重试' });
  // 复用 /register 的用户安全过滤（外加 is_guest 供前端识别游客态）
  const user = db
    .prepare('SELECT id, username, nickname, avatar, is_guest FROM users WHERE id = ?')
    .get(info.lastInsertRowid);
  const sid = makeSessionId();
  recordSession(user.id, sid, req);
  logLogin(req, user.id, 'guest');
  const token = jwt.sign({ uid: user.id, username: user.username, sid }, SECRET, { expiresIn: '30d' });
  recordActivity('guest_create', {
    actorType: 'user',
    actorId: user.id,
    targetType: 'user',
    targetId: String(user.id),
    detail: { username: user.username, is_guest: 1 },
    req,
  });
  res.json({ token, user: grant(user.id, user) });
});

// 游客转正：is_guest=1 的用户设置昵称/(可选)用户名/密码，转为正式账号。
// 返回【新签发的 token】—— 用户名可能变了，旧 JWT 里的 username 会陈旧。
router.post('/claim', requireAuth, async (req, res) => {
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  if (!row) return res.status(401).json({ error: '用户不存在' });
  if (!row.is_guest) return res.status(400).json({ error: '当前账号已是正式账号，无需转正' });

  const { username, nickname, password } = req.body || {};
  // nickname/password 校验沿用 register 的规则（含字符白名单，防 API 直调写脏数据）
  const nickCheck = validateNickname(nickname);
  if (!nickCheck.ok) return res.status(400).json({ error: nickCheck.error });
  if (!password || password.length < 6) {
    return res.status(400).json({ error: '密码至少 6 位' });
  }
  // username 可选：给了就按注册同口径校验（3-20 字符 + 字符白名单）
  let newUsername = null;
  if (username !== undefined && username !== null && String(username) !== '') {
    const nameCheck = validateUsername(username);
    if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });
    newUsername = nameCheck.value;
  }
  const hash = await bcrypt.hash(String(password), 10);

  // 事务内：唯一性终检 + 更新（is_guest=0、改用户名时同步、bcrypt 新密码）
  let done = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    if (newUsername) {
      const dup = db
        .prepare('SELECT id FROM users WHERE username = ? AND id <> ?')
        .get(newUsername, req.uid);
      if (dup) {
        db.exec('ROLLBACK');
        return res.status(409).json({ error: '用户名已被占用' });
      }
    }
    const info = newUsername
      ? db.prepare('UPDATE users SET is_guest = 0, username = ?, nickname = ?, password_hash = ? WHERE id = ? AND is_guest = 1')
        .run(newUsername, nickCheck.value, hash, req.uid)
      : db.prepare('UPDATE users SET is_guest = 0, nickname = ?, password_hash = ? WHERE id = ? AND is_guest = 1')
        .run(nickCheck.value, hash, req.uid);
    if (!info.changes) {
      db.exec('ROLLBACK');
      return res.status(400).json({ error: '当前账号已是正式账号，无需转正' });
    }
    db.exec('COMMIT');
    done = true;
  } catch (e) {
    if (!done) { try { db.exec('ROLLBACK'); } catch {} }
    console.error('[auth] 游客转正失败', e.message);
    return res.status(500).json({ error: '转正失败，请重试' });
  }

  const user = db
    .prepare('SELECT id, username, nickname, avatar, is_guest FROM users WHERE id = ?')
    .get(req.uid);
  const sid = makeSessionId();
  recordSession(user.id, sid, req);
  logLogin(req, user.id, 'claim');
  const token = jwt.sign({ uid: user.id, username: user.username, sid }, SECRET, { expiresIn: '30d' });
  recordActivity('guest_claim', {
    actorType: 'user',
    actorId: user.id,
    targetType: 'user',
    targetId: String(user.id),
    detail: { username: user.username, nickname: user.nickname },
    req,
  });
  res.json({ token, user: grant(user.id, user) });
});

// 注册
router.post('/register', async (req, res) => {
  const { username, password, nickname } = req.body || {};
  // 先 String() 再校验（原代码 username.length 对 number 无效，会挂死请求）
  const nameCheck = validateUsername(username);
  if (!nameCheck.ok) return res.status(400).json({ error: nameCheck.error });
  if (!password || String(password).length < 6) {
    return res.status(400).json({ error: '密码至少 6 位' });
  }
  // nickname 可选，但一旦提供就走与 claim 一致的字符白名单（原来完全没校验）
  let finalNickname = nameCheck.value;
  if (nickname !== undefined && nickname !== null && String(nickname) !== '') {
    const nickCheck = validateNickname(nickname);
    if (!nickCheck.ok) return res.status(400).json({ error: nickCheck.error });
    finalNickname = nickCheck.value;
  }
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(nameCheck.value);
  if (exists) return res.status(409).json({ error: '用户名已被占用' });

  const hash = await bcrypt.hash(String(password), 10);
  const info = db
    .prepare('INSERT INTO users (username, password_hash, nickname) VALUES (?, ?, ?)')
    .run(nameCheck.value, hash, finalNickname);
  const user = db.prepare('SELECT id, username, nickname, avatar FROM users WHERE id = ?').get(info.lastInsertRowid);
  const sid = makeSessionId();
  recordSession(user.id, sid, req);
  logLogin(req, user.id, 'register');
  const token = jwt.sign({ uid: user.id, username: user.username, sid }, SECRET, { expiresIn: '30d' });
  recordActivity('user_register', {
    actorType: 'user',
    actorId: user.id,
    targetType: 'user',
    targetId: String(user.id),
    detail: { username: user.username, is_guest: 0 },
    req,
  });
  res.json({ token, user: grant(user.id, user) });
});

// 登录
router.post('/login', async (req, res) => {
  const { username, password } = req.body || {};
  const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username || '');
  if (!row) {
    recordActivity('login_failed', {
      actorId: null,
      detail: { reason: 'no_user', username: username || '' },
      req,
    });
    return res.status(401).json({ error: '用户名或密码错误' });
  }
  if (Number(row.banned) === 1) {
    recordActivity('login_banned', {
      actorType: 'user',
      actorId: row.id,
      detail: { reason: 'banned' },
      req,
    });
    return res.status(403).json({ error: '账号已被封禁，请联系管理员' });
  }
  const ok = await bcrypt.compare(password || '', row.password_hash);
  if (!ok) {
    recordActivity('login_failed', {
      actorType: 'user',
      actorId: row.id,
      detail: { reason: 'bad_password', username: row.username },
      req,
    });
    return res.status(401).json({ error: '用户名或密码错误' });
  }

  db.prepare("UPDATE users SET last_login = datetime('now') WHERE id = ?").run(row.id);
  const sid = makeSessionId();
  recordSession(row.id, sid, req);
  logLogin(req, row.id, 'password');
  const token = jwt.sign({ uid: row.id, username: row.username, sid }, SECRET, { expiresIn: '30d' });
  res.json({
    token,
    user: grant(row.id, { id: row.id, username: row.username, nickname: row.nickname, avatar: row.avatar ?? '0' }),
  });
});

// 当前用户：统一走 requireAuth，不再自己解析 JWT。
// 这样 requireAuth 未来的升级（设备会话校验/审计）会自动作用到这里，
// 且带 sid 但会话已失效的 token 也会被拦（与其他路由行为一致）。
router.get('/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT id, username, nickname, avatar, is_guest FROM users WHERE id = ?').get(req.uid);
  if (!user) return res.status(401).json({ error: '用户不存在' });
  res.json({ user });
});

export function verifyToken(token) {
  try {
    const payload = jwt.verify(token, SECRET);
    // 封禁即时生效：已签发的 token 在封禁后也不可用（HTTP 与 WS 共用此函数）。
    if (payload && isBanned(payload.uid)) return null;
    return payload;
  } catch {
    return null;
  }
}

export default router;
