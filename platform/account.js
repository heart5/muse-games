// 账户中心：资料、密码、头像、战绩、登录设备、注销
import express from 'express';
import bcrypt from 'bcryptjs';
import db from './db.js';
import { requireAuth } from './auth.js';
import { verifyCode } from './email.js';
import { validateNickname } from './validation.js';
import { ECON } from './economy.js';
import { recordActivity } from './activity.js';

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
    jiuling: Number(row.jiuling) || 0,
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

// 3C-1b：酒令分经济信息（余额 / 今日是否已领 / 押注与回本规则）
router.get('/me/economy', requireAuth, (req, res) => {
  const row = db.prepare('SELECT jiuling, last_reward_date FROM users WHERE id=?').get(req.uid);
  if (!row) return res.status(404).json({ error: '用户不存在' });
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  res.json({
    jiuling: Number(row.jiuling) || 0,
    todayClaimed: row.last_reward_date === today,
    dailyLogin: ECON.DAILY_LOGIN,
    stake: ECON.STAKE,
    payback: ECON.PAYBACK,
  });
});

// 改昵称
router.patch('/me/nickname', requireAuth, (req, res) => {
  const check = validateNickname(req.body?.nickname);
  if (!check.ok) return res.status(400).json({ error: check.error });
  const beforeRow = db.prepare('SELECT nickname FROM users WHERE id = ?').get(req.uid);
  const before = beforeRow ? beforeRow.nickname : null;
  db.prepare('UPDATE users SET nickname = ? WHERE id = ?').run(check.value, req.uid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  recordActivity('nickname_change', {
    actorId: req.uid,
    detail: { before, after: row?.nickname ?? null },
    req,
  });
  res.json({ ok: true, user: publicUser(row) });
});

// 改头像
router.patch('/me/avatar', requireAuth, (req, res) => {
  const idx = String(req.body?.avatar ?? '');
  const n = Number(idx);
  if (!Number.isInteger(n) || n < 0 || n >= AVATARS.length) {
    return res.status(400).json({ error: '头像编号无效' });
  }
  const beforeRow = db.prepare('SELECT avatar FROM users WHERE id = ?').get(req.uid);
  const before = beforeRow?.avatar ?? '0';
  db.prepare('UPDATE users SET avatar = ? WHERE id = ?').run(String(n), req.uid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  recordActivity('avatar_change', {
    actorId: req.uid,
    detail: { before, after: row?.avatar ?? '0' },
    req,
  });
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
  if (!ok) {
    recordActivity('login_failed', {
      actorId: req.uid,
      detail: { reason: 'bad_old_password' },
      req,
    });
    return res.status(401).json({ error: '原密码不正确' });
  }

  const hash = await bcrypt.hash(String(newPassword), 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.uid);
  // 只保留当前会话，其他设备全部失效（改密码的常见预期）
  const cur = req.sessionId;
  let kickedSessions = 0;
  if (cur) {
    kickedSessions = Number(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND id != ?').get(req.uid, cur)?.n) || 0;
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(req.uid, cur);
  } else {
    kickedSessions = Number(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').get(req.uid)?.n) || 0;
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.uid);
  }
  recordActivity('password_change', {
    actorId: req.uid,
    detail: { kicked_sessions: kickedSessions },
    req,
  });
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
  if (!v.ok) {
    recordActivity('email_code_verify_failed', {
      actorId: req.uid,
      detail: { purpose: 'bind', reason: v.reason },
      req,
    });
    return res.status(400).json({ error: v.error });
  }
  const owner = db.prepare('SELECT id FROM users WHERE email = ?').get(addr);
  if (owner && Number(owner.id) !== Number(req.uid)) {
    return res.status(409).json({ error: '该邮箱已绑定其他账号' });
  }
  db.prepare('UPDATE users SET email = ? WHERE id = ?').run(addr, req.uid);
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.uid);
  recordActivity('email_bind', {
    actorId: req.uid,
    detail: { method: 'account' },
    req,
  });
  res.json({ ok: true, user: publicUser(row) });
});

// 第三阶段 3C-1：连胜口径（单一标准）——连续「头游 finish_rank=1」的场次为非零连胜，
// 任一场非头游即清零。rows 入参须为按时间倒序（最新在前）的已结束对局，与 stats 查询一致。
// 导出为纯函数供 stats / achievements 两端点复用，并便于单测直接覆盖。
export function computeStreak(rows) {
  let current = 0;
  let best = 0;
  // rows 为倒序，正序遍历（从旧到新）才能正确累计「当前连胜」。
  for (let i = rows.length - 1; i >= 0; i--) {
    if (Number(rows[i].finish_rank) === 1) {
      current += 1;
      if (current > best) best = current;
    } else {
      current = 0;
    }
  }
  return { currentStreak: current, bestStreak: best };
}

// 第三阶段 3C-1：成就轨（荣誉展示，零货币奖励）。所有进度取自现有对局聚合，不新增表、不碰积分。
// rankCounts: {1:n,2:n,3:n,4:n}；streak: {currentStreak,bestStreak}；top2Rate/winRate 为百分数。
export function computeAchievements({ rankCounts, streak, winRate, top2Rate, total }) {
  const wins = rankCounts[1] || 0;
  const defs = [
    { id: 'first_win', name: '初露锋芒', desc: '首次头游', metric: 'wins', target: 1, value: wins },
    { id: 'win_10', name: '牌场老手', desc: '累计 10 次头游', metric: 'wins', target: 10, value: wins },
    { id: 'win_50', name: '掼蛋高手', desc: '累计 50 次头游', metric: 'wins', target: 50, value: wins },
    { id: 'win_100', name: '一代宗师', desc: '累计 100 次头游', metric: 'wins', target: 100, value: wins },
    { id: 'streak_3', name: '三连头游', desc: '连续 3 场头游', metric: 'bestStreak', target: 3, value: streak.bestStreak },
    { id: 'streak_5', name: '五连霸', desc: '连续 5 场头游', metric: 'bestStreak', target: 5, value: streak.bestStreak },
    { id: 'streak_10', name: '十全十美', desc: '连续 10 场头游', metric: 'bestStreak', target: 10, value: streak.bestStreak },
    { id: 'top2_60', name: '稳扎稳打', desc: '前二率达到 60%（至少 10 场）', metric: 'top2Rate', target: 60, value: total >= 10 ? top2Rate : 0 },
    { id: 'games_50', name: '身经百战', desc: '累计 50 场对局', metric: 'total', target: 50, value: total },
  ];
  return defs.map((d) => ({
    id: d.id,
    name: d.name,
    desc: d.desc,
    progress: Math.min(d.value, d.target),
    target: d.target,
    unlocked: d.value >= d.target,
  }));
}

// 战绩查询的公共 SQL（stats / achievements 复用，保证连胜与统计同一口径）。
const STANDING_SQL = `
  SELECT mp.finish_rank, mp.is_winner, m.ended_at
  FROM match_players mp
  JOIN matches m ON m.id = mp.match_id
  WHERE mp.user_id = ? AND m.ended_at IS NOT NULL
  ORDER BY m.id DESC`;

// 我的战绩
router.get('/me/stats', requireAuth, (req, res) => {
  const rows = db.prepare(STANDING_SQL).all(req.uid);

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

  const streak = computeStreak(rows);
  res.json({
    total,
    wins,
    top2,
    winRate: total ? Math.round((wins / total) * 100) : 0,
    top2Rate: total ? Math.round((top2 / total) * 100) : 0,
    ranks,
    recent,
    currentStreak: streak.currentStreak,
    bestStreak: streak.bestStreak,
  });
});

// 第三阶段 3C-1：成就轨 + 连胜战报数据（纯聚合，零货币奖励）。
router.get('/me/achievements', requireAuth, (req, res) => {
  const rows = db.prepare(STANDING_SQL).all(req.uid);
  const total = rows.length;
  const wins = rows.filter((r) => Number(r.finish_rank) === 1).length;
  const top2 = rows.filter((r) => Number(r.finish_rank) <= 2).length;
  const ranks = { 1: 0, 2: 0, 3: 0, 4: 0 };
  for (const r of rows) {
    const k = Number(r.finish_rank);
    if (ranks[k] !== undefined) ranks[k] += 1;
  }
  const winRate = total ? Math.round((wins / total) * 100) : 0;
  const top2Rate = total ? Math.round((top2 / total) * 100) : 0;
  const streak = computeStreak(rows);
  const achievements = computeAchievements({ rankCounts: ranks, streak, winRate, top2Rate, total });
  res.json({
    total,
    wins,
    winRate,
    top2Rate,
    currentStreak: streak.currentStreak,
    bestStreak: streak.bestStreak,
    achievements,
    unlockedCount: achievements.filter((a) => a.unlocked).length,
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
  recordActivity('session_kick', {
    actorId: req.uid,
    detail: { device: row.device },
    req,
  });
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
  recordActivity('account_delete', {
    actorId: req.uid,
    detail: { username: row.username },
    req,
  });
  res.json({ ok: true });
});

export default router;
