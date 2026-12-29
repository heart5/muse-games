// 统一活动日志：所有业务模块在状态变更后调用 recordActivity，失败静默不打断业务。
// 不存密码/验证码/明文邮箱/手牌/坐标；detail 递归过滤敏感键并截断。
import db from './db.js';
import { clientIP } from './device.js';

const SENSITIVE = /pass|pwd|code|token|secret|email|card|hand|tribute|cookie/i;
const MAX_DETAIL = 500;
const MAX_DEPTH = 8;

function sanitize(v, depth, seen) {
  if (v === null || v === undefined) return null;
  if (depth > MAX_DEPTH) return '[truncated]';
  if (typeof v === 'string') return v.slice(0, MAX_DETAIL);
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'object') return null;
  if (seen.has(v)) throw new Error('circular detail');
  seen.add(v);
  try {
    if (Array.isArray(v)) return v.slice(0, 50).map((x) => sanitize(x, depth + 1, seen));
    const out = {};
    for (const [k, val] of Object.entries(v)) {
      if (SENSITIVE.test(k)) continue;
      out[k] = sanitize(val, depth + 1, seen);
    }
    return out;
  } finally {
    seen.delete(v);
  }
}

// object → JSON 字符串，递归剔除敏感键，结果 ≤500 字符；异常返回 null
export function safeDetail(d) {
  try {
    if (d === null || d === undefined) return null;
    let v = d;
    if (typeof v === 'string') {
      const s = v.trim();
      if (s.startsWith('{') || s.startsWith('[')) {
        try { v = JSON.parse(s); } catch { /* 普通字符串 */ }
      }
    }
    const json = JSON.stringify(sanitize(v, 0, new WeakSet()));
    if (!json || json === 'null') return null;
    return json.length > MAX_DETAIL ? json.slice(0, MAX_DETAIL) : json;
  } catch {
    return null;
  }
}

// 统一写入，永不抛错
// opts: { actorType='user', actorId=null, targetType='system', targetId=null,
//         detail=null, req=null, ip=null, did=null }
export function recordActivity(action, opts = {}) {
  try {
    if (typeof action !== 'string' || !action) return;
    const o = opts && typeof opts === 'object' ? opts : {};
    const req = o.req || null;
    const rawUid = req?.uid;
    const numUid = rawUid === null || rawUid === undefined ? null : Number(rawUid);
    const uid = Number.isInteger(numUid) && numUid > 0 ? numUid : null;

    const actorType = o.actorType !== undefined && o.actorType !== null
      ? String(o.actorType)
      : (uid ? 'user' : 'anon');
    const actorId = o.actorId !== undefined
      ? (o.actorId === null || o.actorId === '' ? null : Number(o.actorId))
      : (actorType === 'user' ? uid : null);

    let reqIp = null;
    if (req) {
      try { reqIp = clientIP(req) || null; }
      catch { reqIp = String(req.ip || '').slice(0, 64) || null; }
    }
    const ip = o.ip !== undefined && o.ip !== null
      ? String(o.ip).slice(0, 64)
      : reqIp;
    const did = o.did !== undefined && o.did !== null
      ? String(o.did).slice(0, 64)
      : (req?.did ? String(req.did).slice(0, 64) : null);
    const targetType = o.targetType !== undefined && o.targetType !== null
      ? String(o.targetType)
      : 'system';
    const targetId = o.targetId === null || o.targetId === undefined
      ? null
      : String(o.targetId).slice(0, 80);

    db.prepare(
      `INSERT INTO activity_log (ts, actor_type, actor_id, action, target_type, target_id, detail, ip, did)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      Date.now(),
      actorType || 'anon',
      Number.isInteger(actorId) && actorId > 0 ? actorId : null,
      action.slice(0, 80),
      targetType || 'system',
      targetId,
      safeDetail(o.detail),
      ip || null,
      did || null
    );
  } catch { /* 写入失败静默，不打断业务 */ }
}
