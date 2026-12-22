// 双维身份：浏览器设备（muse_did Cookie） + 账号（uid）。
// 参考成熟方案（Amplitude/Heap/火山增长分析）：匿名期靠设备 id，登录后把
// did 与 uid 放进同一条登录事件并写 user_devices 映射，两个维度都能统计。
// 隐私：不采 GPS、不采 Canvas/WebGL 指纹；IP 只做粗粒度归属占位，不存坐标。
import crypto from 'node:crypto';
import db from './db.js';

const COOKIE = 'muse_did';
const ONE_YEAR = 365 * 24 * 3600 * 1000;

// 全局中间件：每个请求都确保有 muse_did（HttpOnly / Secure 生产 / SameSite=Lax）。
// 浏览器自动携带，前端 JS 读不到，比 localStorage 更稳、也避免被脚本篡改。
export function deviceMiddleware(req, res, next) {
  try {
    let did = parseCookies(req.headers.cookie || '')[COOKIE];
    if (!did || !/^[A-Za-z0-9_-]{8,64}$/.test(did)) {
      did = crypto.randomBytes(18).toString('base64url');
      const secure = process.env.NODE_ENV === 'production' ? 'Secure; ' : '';
      res.setHeader('Set-Cookie', `${COOKIE}=${did}; Path=/; Max-Age=${Math.floor(ONE_YEAR / 1000)}; HttpOnly; ${secure}SameSite=Lax`);
    }
    req.did = did;
  } catch {
    req.did = null;
  }
  next();
}

function parseCookies(header) {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

// 从 UA 解析浏览器 / OS / 设备摘要。原始 UA 单独入库，这里只出可读摘要。
export function parseUA(ua) {
  const s = String(ua || '');
  const out = { browser: '', os: '', device: '', wechat: /MicroMessenger/i.test(s) };
  const browsers = [
    [/Edg(?:e|A|iOS)?\/([\d.]+)/, 'Edge'],
    [/OPR\/([\d.]+)/, 'Opera'],
    [/Firefox\/([\d.]+)/, 'Firefox'],
    [/Chrome\/([\d.]+)/, 'Chrome'],
    [/Version\/([\d.]+).*Safari/, 'Safari'],
    [/MicroMessenger\/([\d.]+)/, '微信'],
  ];
  for (const [re, name] of browsers) {
    const m = re.exec(s);
    if (m) { out.browser = `${name} ${m[1] || ''}`.trim(); break; }
  }
  const oss = [
    [/Windows NT ([\d.]+)/, 'Windows'],
    [/Android ([\d.]+)/, 'Android'],
    [/iPhone OS ([\d_]+)/, 'iOS'],
    [/iPad.*OS ([\d_]+)/, 'iPadOS'],
    [/Mac OS X ([\d_]+)/, 'macOS'],
    [/CrOS/, 'ChromeOS'],
    [/Linux/, 'Linux'],
  ];
  for (const [re, name] of oss) {
    const m = re.exec(s);
    if (m) { out.os = `${name} ${(m[1] || '').replace(/_/g, '.')}`.trim(); break; }
  }
  // 机型：Android 取 "Build/" 前的型号，iPhone 取 "iPhone OS" 前的设备名
  const dm = /Android [^;]+; ([^;)]+)\)/.exec(s) || /\(CPU (?:iPhone )?OS[^\n]*\)/.exec(s);
  if (dm) out.device = dm[1] ? dm[1].trim().slice(0, 60) : '';
  return out;
}

// IP 粗粒度归属：生产无 GeoIP 库时不猜测，留空由后台显示「未知」。
// 预留接口：将来接离线 IP 库时只改这里，不动调用方。
export function geoFromIP(ip) {
  if (!ip) return '';
  return '';
}

export function clientIP(req) {
  const xf = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xf || String(req.ip || '').slice(0, 64) || '';
}

// 取客户端随请求上报的浏览器详细采集（app.js 的 deviceInfo()）。
// 字段名白名单，防止前端塞脏数据；只接受预期类型。
export function readClientInfo(body) {
  const b = body?.device || {};
  const num = (v, max) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.min(n, max) : null;
  };
  const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
  return {
    ua: str(b.ua, 500),
    browser: str(b.browser, 80),
    os: str(b.os, 80),
    device: str(b.device, 80),
    screen: str(b.screen, 40),
    dpr: num(b.dpr, 10),
    lang: str(b.lang, 40),
    tz: str(b.tz, 60),
    platform: str(b.platform, 60),
    touch: num(b.touch, 20),
    cores: num(b.cores, 256),
    memory: num(b.memory, 1024),
    cookie_enabled: b.cookie_enabled === true ? 1 : (b.cookie_enabled === false ? 0 : null),
    referrer: str(b.referrer, 200),
    wechat: b.wechat === true ? 1 : 0,
  };
}

// 写一条登录记录 + 更新 uid↔did 映射。所有登录入口共用，失败静默不打断登录。
export function logLogin(req, uid, source) {
  try {
    const info = readClientInfo(req.body);
    const uaRaw = info.ua || String(req.headers['user-agent'] || '').slice(0, 500);
    const parsed = parseUA(uaRaw);
    const browser = info.browser || parsed.browser;
    const os = info.os || parsed.os;
    const device = info.device || parsed.device;
    const ip = clientIP(req);
    const geo = geoFromIP(ip);
    const channel = typeof req.body?.channel === 'string' ? req.body.channel.slice(0, 40)
      : (typeof req.query?.ch === 'string' ? req.query.ch.slice(0, 40) : 'organic');
    const did = req.did || null;
    const isTestRow = db.prepare('SELECT is_test FROM users WHERE id = ?').get(uid);
    const isTest = isTestRow ? Number(isTestRow.is_test) : 0;
    const ts = Date.now();
    db.prepare(
      `INSERT INTO login_log
       (uid, did, source, ua, browser, os, device, screen, dpr, lang, tz, platform,
        touch, cores, memory, cookie_enabled, referrer, wechat, ip, geo, channel, is_test, ts)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      uid, did, source, uaRaw, browser, os, device, info.screen, info.dpr, info.lang,
      info.tz, info.platform, info.touch, info.cores, info.memory, info.cookie_enabled,
      info.referrer, info.wechat || (parsed.wechat ? 1 : 0), ip, geo, channel, isTest, ts
    );
    if (did) {
      db.prepare(
        `INSERT INTO user_devices (uid, did, first_seen, last_seen, browser, os, ip, geo)
         VALUES (?,?,?,?,?,?,?,?)
         ON CONFLICT(uid, did) DO UPDATE SET
           last_seen = excluded.last_seen,
           browser = excluded.browser, os = excluded.os, ip = excluded.ip, geo = excluded.geo`
      ).run(uid, did, ts, ts, browser, os, ip, geo);
    }
  } catch (e) {
    console.error('[device] 登录记录写入失败', e.message);
  }
}
