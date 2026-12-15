// A1 安全纵深回归测试：服务端昵称/用户名字符白名单 + CSP 响应头。
// 覆盖验收 4 项：
//  ① 4 处入口（auth claim / auth register / account 改昵称 / emailauth 注册）
//     拒绝 <script>/<b>/引号/控制字符
//  ② 合法昵称（中文/emoji/下划线）通过
//  ③ register 数字类型 username 不再挂死（先 String()）
//  ④ CSP 头存在且策略正确
import { test, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import http from 'node:http';

// 隔离数据库 + 测试 secret：必须在 import 业务模块之前设置。
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-test-'));
process.env.DB_PATH = path.join(tmpDir, 'test.db');
process.env.DATA_DIR = tmpDir;
process.env.JWT_SECRET = 'security-test-secret-0123456789abcdef';
// 强制邮件 dev 模式（无 SMTP），使 /send-code 返回 devCode。
delete process.env.SMTP_HOST;
delete process.env.SMTP_USER;
delete process.env.SMTP_PASS;

const authRouter = (await import('./auth.js')).default;
const accountRouter = (await import('./account.js')).default;
const emailAuthRouter = (await import('./emailauth.js')).default;
const { validateNickname, validateUsername, isAllowedName } = await import('./validation.js');

// 从 server.js 源码静态提取 CSP 策略并复刻中间件，避免 import server.js 触发
// 真实 listen(7001) / WS / 封盘恢复等副作用。
const serverSrc = fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'server.js'), 'utf8');
const cspBlock = serverSrc.match(/export const CSP_POLICY = \[([\s\S]*?)\]\.join\('; '\);/);
assert.ok(cspBlock, 'server.js 应导出 CSP_POLICY 常量');
const CSP_POLICY = [...cspBlock[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]).join('; ');
const cspMiddleware = (req, res, next) => { res.setHeader('Content-Security-Policy', CSP_POLICY); next(); };

const app = express();
app.use(express.json());
app.use(cspMiddleware);
app.use('/api/auth', authRouter);
app.use('/api/account', accountRouter);
app.use('/api/email-auth', emailAuthRouter);
const server = http.createServer(app);
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

after(() => {
  try { server.close(); } catch {}
  try {
    const db = (globalThis.__secDb);
    if (db) db.close();
  } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

async function call(method, p, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let json = {};
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, body: json, headers: r.headers };
}

// 获取一个游客 token 供 claim / account 测试使用。
async function guest() {
  const r = await call('POST', '/api/auth/guest');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

// 邮箱注册拿 devCode（dev 模式），返回一对 email/code。
async function emailCode(tag) {
  const email = `${tag}_${Math.random().toString(36).slice(2, 8)}@test.example`;
  const r = await call('POST', '/api/email-auth/send-code', { email, purpose: 'bind' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.devCode, 'dev 模式应返回 devCode');
  return { email, code: r.body.devCode };
}

// ── helper 单元级：允许集 / 拒绝集 ────────────────────────────────
test('validation：合法昵称（中文/emoji/下划线/数字/空格）通过', () => {
  const good = ['张三', '游客_01', '😀玩家', '王 小明', '崔·佛', 'abc123', '中文（）test'];
  for (const s of good) {
    assert.equal(validateNickname(s).ok, true, `应通过: ${s}`);
    assert.equal(isAllowedName(s), true, `isAllowedName 应通过: ${s}`);
  }
});

test('validation：拒绝 < > & 引号与控制字符', () => {
  const bad = ['<script>', '<b>x</b>', `a"b`, "a'b", 'a&b', 'a\x00b', 'a\x1fb', 'a\x7fb', 'a\nb'];
  for (const s of bad) {
    assert.equal(validateNickname(s).ok, false, `应拒绝: ${JSON.stringify(s)}`);
    assert.equal(isAllowedName(s), false, `isAllowedName 应拒绝: ${JSON.stringify(s)}`);
  }
});

test('validation：长度口径 昵称 1-16 / 用户名 3-20', () => {
  assert.equal(validateNickname('').ok, false);
  assert.equal(validateNickname('a'.repeat(17)).ok, false);
  assert.equal(validateNickname('a'.repeat(16)).ok, true);
  assert.equal(validateUsername('ab').ok, false);
  assert.equal(validateUsername('a'.repeat(21)).ok, false);
  assert.equal(validateUsername('abc').ok, true);
});

// ── ① 四处入口拒绝脏字符 ────────────────────────────────────────
const DIRTY = ['<script>alert(1)</script>', '<b>粗体</b>', `a"b`, "a'b", 'a&b', 'ab\x00cd'];

test('入口1 auth claim：昵称含脏字符 → 400', async () => {
  const g = await guest();
  for (const bad of DIRTY) {
    const r = await call('POST', '/api/auth/claim', { nickname: bad, password: 'pw123456' }, g.token);
    assert.equal(r.status, 400, `昵称 ${JSON.stringify(bad)} 应被拒: ${JSON.stringify(r.body)}`);
  }
});

test('入口1 auth claim：可选 username 含脏字符 → 400', async () => {
  const g = await guest();
  const r = await call(
    'POST', '/api/auth/claim',
    { nickname: '正常昵称', username: '<script>x</script>', password: 'pw123456' },
    g.token
  );
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test('入口2 auth register：username 含脏字符 → 400（number 不挂死见后）', async () => {
  for (const bad of DIRTY) {
    const r = await call(
      'POST', '/api/auth/register',
      { username: bad, password: 'pw123456', nickname: '正常' }
    );
    assert.equal(r.status, 400, `username ${JSON.stringify(bad)} 应被拒: ${JSON.stringify(r.body)}`);
  }
});

test('入口2 auth register：nickname 含脏字符 → 400（原来未校验）', async () => {
  const r = await call(
    'POST', '/api/auth/register',
    { username: 'normal_user', password: 'pw123456', nickname: '<script>x</script>' }
  );
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

test('入口3 account 改昵称：脏字符 → 400（需登录 token）', async () => {
  const g = await guest();
  const claim = await call(
    'POST', '/api/auth/claim',
    { nickname: '合法昵称', password: 'pw123456' },
    g.token
  );
  assert.equal(claim.status, 200, JSON.stringify(claim.body));
  for (const bad of DIRTY) {
    const r = await call('PATCH', '/api/account/me/nickname', { nickname: bad }, claim.body.token);
    assert.equal(r.status, 400, `昵称 ${JSON.stringify(bad)} 应被拒: ${JSON.stringify(r.body)}`);
  }
});

test('入口4 emailauth 注册：username 与 nickname 含脏字符 → 400', async () => {
  for (const bad of DIRTY.slice(0, 3)) {
    const { email, code } = await emailCode('badname');
    const r = await call(
      'POST', '/api/email-auth/register',
      { email, code, username: bad, password: 'pw123456' }
    );
    assert.equal(r.status, 400, `username ${JSON.stringify(bad)} 应被拒: ${JSON.stringify(r.body)}`);
  }
  const { email, code } = await emailCode('badnick');
  const r = await call(
    'POST', '/api/email-auth/register',
    { email, code, username: 'good_user', password: 'pw123456', nickname: '<b>脏</b>' }
  );
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

// ── ② 合法昵称各入口通过 ────────────────────────────────────────
test('合法昵称（中文/emoji/下划线）：auth register 通过并入库', async () => {
  const nick = '😀小_明';
  const uname = 'user_' + Math.random().toString(36).slice(2, 8);
  const r = await call('POST', '/api/auth/register', { username: uname, password: 'pw123456', nickname: nick });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.nickname, nick);
});

test('合法昵称：account 改昵称通过', async () => {
  const g = await guest();
  const claim = await call(
    'POST', '/api/auth/claim', { nickname: '原昵称', password: 'pw123456' }, g.token
  );
  const r = await call('PATCH', '/api/account/me/nickname', { nickname: '中文😀_昵称' }, claim.body.token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.user.nickname, '中文😀_昵称');
});

// ── ③ 类型混淆 bug：number username 不挂死 ──────────────────────
test('auth register：username 为 number → 快速完成不挂死，且先 String() 校验', async () => {
  // 合法长度的 number 应转为字符串正常处理（原来 .length 为 undefined 会绕过校验并挂死）
  const t0 = Date.now();
  const r = await call('POST', '/api/auth/register', { username: 123456, password: 'pw123456' });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 2000, `请求不应挂死（实际 ${elapsed}ms）`);
  assert.ok(r.status === 200 || r.status === 400, `不应 5xx: ${JSON.stringify(r.body)}`);
  // 过短的 number 必须被长度校验挡下（证明 String() 后校验确实生效）
  const r2 = await call('POST', '/api/auth/register', { username: 12, password: 'pw123456' });
  assert.equal(r2.status, 400, JSON.stringify(r2.body));
});

// ── ④ CSP 头 ────────────────────────────────────────────────────
test('CSP：server.js 确实注册了中间件且设置 Content-Security-Policy 头', () => {
  assert.match(serverSrc, /app\.use\(cspMiddleware\)/);
  assert.match(serverSrc, /res\.setHeader\('Content-Security-Policy', CSP_POLICY\)/);
  // 中间件必须在 /api 路由注册之前
  const cspIdx = serverSrc.indexOf('app.use(cspMiddleware)');
  const apiIdx = serverSrc.indexOf("app.use('/api/auth'");
  assert.ok(cspIdx >= 0 && apiIdx >= 0 && cspIdx < apiIdx, 'CSP 中间件应在 /api 路由之前');
});

test('CSP：所有响应带 Content-Security-Policy 且策略正确', async () => {
  // 用一个真实存在的路由；不要用会触发 Express 404 finalhandler 的路径
  // （finalhandler 自带 default-src 'none' 会覆盖我们的头）。
  const r = await call('POST', '/api/auth/guest');
  const csp = r.headers.get('content-security-policy');
  assert.ok(csp, '应带 CSP 头');
  assert.equal(csp, CSP_POLICY);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self' 'unsafe-inline'/);
  assert.match(csp, /img-src 'self' data:/);
  assert.match(csp, /connect-src 'self' https: ws: wss:/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /base-uri 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
});
