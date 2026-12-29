import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import authRouter, { verifyToken, requireAuth, assertProdSecret } from './auth.js';
import { deviceMiddleware } from './device.js';
import accountRouter from './account.js';
import emailAuthRouter from './emailauth.js';
import adminRouter from './admin.js';
import { attachWebSocket, lobby, resumeRestoredRoom, cleanupSweptRooms } from './ws.js';
import { auditOrphanMatches } from './lobby.js';
import { getEngine, listEngines } from '../games/guandan/index.js';
import { fuseSnapshot as v3FuseSnapshot } from '../games/guandan/engines/v3.js';
import { scoreDeltas } from '../games/guandan/scoring.js';
import db from './db.js';
import { recordActivity } from './activity.js';

// 生产环境安全启动校验：secret 缺失/默认值/过短时立即退出（dev/test 不受影响）
assertProdSecret();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 7001;
// 进程启动时刻（部署校验用）：verify_deploy 据此断言「代码更新后服务确已重启」，
// 防止只 merge 未 restart 时进程仍跑旧内存模块（2026-12-12 tribute 残留事故）。
const STARTED_AT = new Date().toISOString();

app.use(express.json({ limit: '256kb' }));
// 双维身份：每个请求确保 HttpOnly muse_did Cookie，请求上下文带 req.did。
app.use(deviceMiddleware);

// A1-2 安全纵深：全局 CSP 响应头（报告/宽松起步，避免误伤现有前端）。
// 静态检查依据（public/ 只读 grep）：
//  - index.html 无 inline <script>，脚本均为 /xxx.js?v= 同源；app.js 的动态 import()
//    也是同源 /replay-core.js /analyze_turn.js → script-src 'self' 足够。
//  - index.html 有大量 style="display:none" 内联样式属性 → style-src 需 'unsafe-inline'。
//  - WebSocket 走同源 ws(s):// 同 host → connect-src 显式加 ws: wss: 兜底。
//  - 无 iframe/object/embed/base 用法 → object-src 'none'、frame-ancestors 'none'、base-uri 'self'。
// 统一给所有响应设头（CSP 对 JSON/静态 JS/CSS 无害），放在 /api 路由之前。
export const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self' https: ws: wss:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');
export function cspMiddleware(req, res, next) {
  res.setHeader('Content-Security-Policy', CSP_POLICY);
  next();
}
app.use(cspMiddleware);

// 反代时拿到真实 IP
app.set('trust proxy', true);

app.get('/api/health', (req, res) => {
  // 增强探活（架构审计 §四#5）：除存活外，一眼看出房间/封盘/引擎配置，
  // 便于发现「服务活着但 AI 跑错引擎」这类隐性故障。字段均为只读、低开销。
  // 注：契约状态不进 health —— 那是 npm test 门禁的职责；health 里放运行期快照
  // 反而会误导（运行中文件漂移时仍显示启动值）。
  let suspended = null;
  try {
    suspended = db.prepare('SELECT COUNT(*) AS n FROM suspended_rooms').get().n;
  } catch { /* 表不存在时留 null */ }
  res.json({
    ok: true,
    service: 'muse-games',
    startedAt: STARTED_AT,  // 进程启动时刻（部署 restart 校验）
    time: new Date().toISOString(),
    roomsActive: lobby.rooms.size,        // 当前内存中的活跃房间数
    suspendedRooms: suspended,            // 待恢复的封盘房数
    engineDefault: getEngine()?.id || null, // 系统默认引擎（房间可各自覆盖）
    engines: listEngines().map((e) => e.id), // 已注册引擎列表
    // v3 熔断可观测性（2026-12-18）：累计熔断次数/当前连续失败数，回答"AI 是否曾熔断降智"。
    // 只读快照，零决策影响；巡检可用它发现"服务慢导致 AI 变笨"的隐性故障。
    v3Fuse: v3FuseSnapshot(),
  });
});

app.use('/api/auth', authRouter);
app.use('/api/account', accountRouter);
app.use('/api/email-auth', emailAuthRouter);
app.use('/api/admin', adminRouter);

// 全局公告（大厅展示用；公开只读，内容由管理员后台编辑）
app.get('/api/announcement', (req, res) => {
  try {
    const row = db.prepare('SELECT content, updated_at FROM announcement WHERE id = 1').get();
    return res.json({ content: row?.content || '', updated_at: row?.updated_at || null });
  } catch {
    return res.json({ content: '', updated_at: null });
  }
});

// 排行榜
app.get('/api/rankings', (req, res) => {
  const game = req.query.game || 'guandan';
  const rows = db.prepare(
    `SELECT r.game, r.wins, r.losses, r.score, u.id AS user_id, u.nickname, u.username
     FROM rankings r JOIN users u ON u.id = r.user_id
     WHERE r.game = ? ORDER BY r.score DESC, r.wins DESC LIMIT 50`
  ).all(game);
  res.json({ rankings: rows });
});

// 埋点上报：只收白名单事件（当前仅 app_launch），匿名也可上报（靠 muse_did 设备维）。
// 带合法 Bearer token 时解析 uid 写 events 表保持兼容，且无论登录与否都写 activity_log。
// ts 用服务端时间（防客户端时钟漂移）。失败静默返回 ok，绝不打断前端流程。
app.post('/api/events', (req, res) => {
  try {
    const allowed = new Set(['app_launch']);
    const event = typeof req.body?.event === 'string' ? req.body.event : '';
    if (!allowed.has(event)) return res.json({ ok: true });  // 非白名单：静默丢弃，不报错给前端
    const auth = String(req.headers.authorization || '');
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
    const payload = token ? verifyToken(token) : null;
    const uid = payload?.uid != null && Number.isInteger(Number(payload.uid)) && Number(payload.uid) > 0
      ? Number(payload.uid)
      : null;
    const ver = typeof req.body?.ver === 'string' ? req.body.ver.slice(0, 40) : null;
    const channel = typeof req.body?.channel === 'string' ? req.body.channel.slice(0, 40) : 'organic';
    if (uid) {
      db.prepare('INSERT INTO events(uid, event, ts, ver, channel, did) VALUES(?, ?, ?, ?, ?, ?)')
        .run(uid, event, Date.now(), ver, channel, req.did || null);
    }
    recordActivity('app_launch', {
      actorType: uid ? 'user' : 'anon',
      actorId: uid,
      targetType: 'system',
      detail: { ver, channel },
      req,
    });
  } catch {}
  res.json({ ok: true });
});

// 我的历史对局
app.get('/api/matches', (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: '未登录' });

  const rows = db.prepare(
    `SELECT m.id, m.started_at, m.ended_at, m.result, mp.finish_rank, mp.seat
     FROM matches m JOIN match_players mp ON mp.match_id = m.id
     WHERE mp.user_id = ? ORDER BY m.id DESC LIMIT 30`
  ).all(payload.uid);

  // 每局本局积分变动：由 result 里的 finishRank/winnerSeat 重建（规则见 scoring.js）。
  const decorated = rows.map((r) => {
    let delta = 0;
    try {
      const result = r.result ? JSON.parse(r.result) : null;
      if (result?.ranks && result?.winnerSeat !== undefined) {
        const game = {
          finishRank: result.ranks,
          result: { winnerSeat: result.winnerSeat },
        };
        delta = scoreDeltas(game)[Number(r.seat)] ?? 0;
      }
    } catch { /* result 缺字段时 delta 留 0 */ }
    return { ...r, delta };
  });
  res.json({ matches: decorated });
});

// 我的场次（一场 = 从 2 打到过 A 的一整场）：按我参与过的 match_sessions 列出
app.get('/api/sessions', (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: '未登录' });

  const rows = db.prepare(
    `SELECT s.id, s.room_id, s.started_at, s.ended_at, s.passed, s.final_scores, s.players
     FROM match_sessions s
     JOIN matches m ON m.session_id = s.id
     JOIN match_players mp ON mp.match_id = m.id
     WHERE mp.user_id = ?
     GROUP BY s.id
     ORDER BY s.id DESC LIMIT 50`
  ).all(payload.uid);

  const sessions = rows.map((r) => {
    let scores = [];
    try { scores = JSON.parse(r.final_scores || '[]'); } catch {}
    let players = [];
    try { players = JSON.parse(r.players || '[]'); } catch {}
    const mine = players.find((p) => p.userId === payload.uid);
    const myScore = mine ? (scores[mine.seat] ?? null) : null;
    const rounds = db.prepare('SELECT COUNT(*) AS n FROM matches WHERE session_id = ?').get(r.id)?.n ?? 0;
    return {
      id: r.id, roomId: r.room_id, startedAt: r.started_at, endedAt: r.ended_at,
      passed: !!r.passed, rounds, myScore,
    };
  });
  res.json({ sessions });
});

// 场次明细：这一场的每局（含每局名次与±分）+ 累计
app.get('/api/sessions/:id', (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: '未登录' });

  const sess = db.prepare('SELECT * FROM match_sessions WHERE id = ?').get(req.params.id);
  if (!sess) return res.status(404).json({ error: '场次不存在' });
  const matches = db.prepare(
    `SELECT m.id, m.started_at, m.ended_at, m.round_no, m.result, mp.finish_rank, mp.seat
     FROM matches m JOIN match_players mp ON mp.match_id = m.id
     WHERE m.session_id = ? AND mp.user_id = ? ORDER BY m.id ASC`
  ).all(sess.id, payload.uid);
  if (!matches.length) return res.status(403).json({ error: '无权查看' });

  const rounds = matches.map((m) => {
    let delta = 0;
    try {
      const result = m.result ? JSON.parse(m.result) : null;
      if (result?.ranks && result?.winnerSeat !== undefined) {
        delta = scoreDeltas({ finishRank: result.ranks, result: { winnerSeat: result.winnerSeat } })[Number(m.seat)] ?? 0;
      }
    } catch {}
    return { id: m.id, roundNo: m.round_no, startedAt: m.started_at, finishRank: m.finish_rank, delta };
  });
  res.json({ session: { ...sess, final_scores: sess.final_scores ? JSON.parse(sess.final_scores) : null }, rounds });
});

// 复盘：取单局全部动作
app.get('/api/matches/:id', (req, res) => {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : null;
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: '未登录' });

  const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id);
  if (!match) return res.status(404).json({ error: '对局不存在' });
  const players = db.prepare('SELECT * FROM match_players WHERE match_id = ? ORDER BY seat').all(match.id);
  const isMine = players.some((p) => p.user_id === payload.uid);
  if (!isMine) return res.status(403).json({ error: '无权查看' });
  const actions = db.prepare('SELECT * FROM match_actions WHERE match_id = ? ORDER BY seq').all(match.id);
  res.json({ match, players, actions });
});

// 静态前端
const publicDir = path.join(__dirname, '..', 'public');
if (fs.existsSync(publicDir)) {
  app.use(
    express.static(publicDir, {
      index: 'index.html',
      setHeaders: (res, filePath) => {
        // HTML 一律不缓存，保证拿到最新入口
        if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else {
          // 其他静态资源带 ?v= 版本号，可长缓存
          res.setHeader('Cache-Control', 'public, max-age=86400');
        }
      },
    })
  );
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'index.html'));
  });
}

const server = http.createServer(app);
const wss = attachWebSocket(server);

// P1-B：在线预算管理钩子。仅 GD_MCTS_ADMIN=1 时监听独立端口、且只绑 127.0.0.1；
// 未设置时完全不加载该模块、无新端口、生产行为零变化。
if (process.env.GD_MCTS_ADMIN === '1') {
  const adminPort = Number(process.env.GD_MCTS_ADMIN_PORT) || 7801;
  const { createBudgetAdminApp } = await import('./admin_budget.js');
  const adminServer = http.createServer(createBudgetAdminApp());
  adminServer.listen(adminPort, '127.0.0.1', () => {
    console.log(`[muse-games] budget admin on 127.0.0.1:${adminPort} (loopback only)`);
  });
  adminServer.on('error', (e) => console.error('[budget-admin]', e.message));
}

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[muse-games] listening on 127.0.0.1:${PORT}`);
  // 把上次封盘的对局读回来，重启后仍可继续
  try {
    // 先自检孤儿对局：历史上「开了没打完」的记录会一直挂在 ended_at IS NULL 上，
    // 让「重启前未完成对局必须为 0」这条铁律永远无法满足（2026-12-07 实测 259 号）。
    // 只收尾「启动前就已存在、且已过期」的，不影响任何正在进行的对局。
    const auc = auditOrphanMatches({ dryRun: false });
    if (auc.found) console.log(`[muse-games] 孤儿对局自检：发现 ${auc.found}，收尾 ${auc.closed}`);
    const r = lobby.loadSuspended();
    if (r.loaded) console.log(`[muse-games] 已恢复 ${r.loaded} 个封盘房间`);
    // 关键：恢复出来的房间必须重排 AI 调度，否则轮到 AI 时无人推进 → 对局卡死。
    // （2026-12-03 实测事故：重启后「上家不出牌」，根因即此）
    for (const room of lobby.rooms.values()) {
      try {
        resumeRestoredRoom(room);
      } catch (e) {
        console.error(`[muse-games] 恢复房间 ${room.id} 调度失败`, e.message);
      }
    }
  } catch (e) {
    console.error('[muse-games] 恢复封盘房间失败', e.message);
  }
});

// 定期回收房间：空房、只有 AI 的房间、封盘超期的房间
const SWEEP_MS = 10 * 60e3;
setInterval(() => {
  try {
    lobby.sweep();
    // 被回收的房间若还有参观者，通知他们回大厅并清掉订阅。
    cleanupSweptRooms();
  } catch (e) {
    console.error('[sweep] 回收失败', e.message);
  }
}, SWEEP_MS).unref?.();

// 优雅退出：必须先掐断 WebSocket 长连接。
// server.close() 只等 HTTP 连接，而牌桌是长连接、不会自己断，
// 回调永远不触发 → systemd 等满 90 秒 TimeoutStopSec 才 SIGKILL。
// 有玩家在线时，一次部署就是这么卡住的（实测 90.0 秒）。
function shutdown(sig) {
  console.log(`[muse-games] 收到 ${sig}，关闭中`);
  try {
    for (const ws of wss.clients) ws.terminate();
  } catch (e) {
    console.error('[muse-games] 关闭 WS 失败', e.message);
  }
  server.close(() => process.exit(0));
  // 兜底：3 秒还没退干净就强退，别让部署卡在 90 秒
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// 兜底：单次请求异常不拖垮整个服务
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err);
});
process.on('unhandledRejection', (err) => {
  console.error('[unhandledRejection]', err);
});
