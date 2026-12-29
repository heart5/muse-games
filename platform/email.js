// 邮箱验证码：发送、校验、限流
//
// 两种工作模式：
//   - 配了 SMTP 环境变量 → 真发邮件
//   - 没配 → 开发模式，把验证码写进日志（不写进 HTTP 响应，避免泄露）
// 这样代码可以先部署跑通，等拿到邮箱授权码再填配置切到真实发信。

import bcrypt from 'bcryptjs';
import nodemailer from 'nodemailer';
import db from './db.js';

const SMTP_HOST = process.env.SMTP_HOST || '';
const SMTP_PORT = Number(process.env.SMTP_PORT || 465);
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const MAIL_FROM = process.env.MAIL_FROM || SMTP_USER || '';
const DEV_MODE = !SMTP_HOST || !SMTP_USER || !SMTP_PASS;

const CODE_TTL = 5 * 60 * 1000;      // 验证码 5 分钟有效
const RESEND_GAP = Number(process.env.EMAIL_RESEND_GAP || 60) * 1000;  // 同一邮箱间隔，生产默认 60 秒

let transporter = null;
function getTransporter() {
  if (DEV_MODE) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: { user: SMTP_USER, pass: SMTP_PASS },
    });
  }
  return transporter;
}

export function isDevMode() {
  return DEV_MODE;
}

// 生成 6 位数字验证码
function genCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

// 校验邮箱格式（够用的宽松校验）
export function validEmail(email) {
  const s = String(email || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 120 ? s : null;
}

/**
 * 发送验证码。
 * @returns {{ok:boolean, error?:string, devCode?:string}}
 */
export async function sendCode(email, purpose) {
  const addr = validEmail(email);
  if (!addr) return { ok: false, error: '邮箱格式不正确' };
  if (!['bind', 'login', 'reset'].includes(purpose)) {
    return { ok: false, error: '验证码用途无效' };
  }

  // 限流：查最近一次发送
  const last = db
    .prepare('SELECT created_at FROM email_codes WHERE email = ? AND purpose = ? ORDER BY id DESC LIMIT 1')
    .get(addr, purpose);
  if (last) {
    const elapsed = Date.now() - Number(last.created_at);
    // created_at 是 sqlite datetime 字符串，转时间戳
    const t = Date.parse(String(last.created_at).replace(' ', 'T') + 'Z');
    if (Number.isFinite(t) && Date.now() - t < RESEND_GAP) {
      return { ok: false, error: '发送太频繁，请稍后再试' };
    }
    void elapsed;
  }

  const code = genCode();
  const hash = await bcrypt.hash(code, 8);
  const expires = Date.now() + CODE_TTL;

  // 使旧验证码失效
  db.prepare('UPDATE email_codes SET used = 1 WHERE email = ? AND purpose = ?')
    .run(addr, purpose);
  db.prepare(
    'INSERT INTO email_codes (email, code_hash, purpose, expires_at) VALUES (?,?,?,?)'
  ).run(addr, hash, purpose, expires);

  if (DEV_MODE) {
    console.log(`[email:dev] ${addr} 验证码=${code} 用途=${purpose}（未配置 SMTP，未真发）`);
    return { ok: true, devCode: code };
  }

  const labels = { bind: '绑定邮箱', login: '登录', reset: '重置密码' };
  const tx = getTransporter();
  try {
    await tx.sendMail({
      from: MAIL_FROM,
      to: addr,
      subject: `【掼蛋】${labels[purpose]}验证码`,
      text: `您的验证码是 ${code}，5 分钟内有效。如非本人操作请忽略。`,
    });
    return { ok: true };
  } catch (e) {
    console.error('[email] 发送失败', e.message);
    return { ok: false, error: '邮件发送失败，请稍后重试' };
  }
}

/**
 * 校验验证码，成功则标记为已用。
 * @returns {{ok:boolean, error?:string}}
 */
export async function verifyCode(email, purpose, code) {
  const addr = validEmail(email);
  if (!addr) return { ok: false, error: '邮箱格式不正确' };
  const row = db
    .prepare(
      `SELECT * FROM email_codes
       WHERE email = ? AND purpose = ? AND used = 0
       ORDER BY id DESC LIMIT 1`
    )
    .get(addr, purpose);
  if (!row) {
    return { ok: false, error: '验证码不存在或已使用', reason: 'not_found' };
  }
  if (Number(row.expires_at) < Date.now()) {
    return { ok: false, error: '验证码已过期', reason: 'expired' };
  }
  const ok = await bcrypt.compare(String(code || ''), row.code_hash);
  if (!ok) {
    return { ok: false, error: '验证码不正确', reason: 'wrong' };
  }

  db.prepare('UPDATE email_codes SET used = 1 WHERE id = ?').run(row.id);
  return { ok: true };
}
