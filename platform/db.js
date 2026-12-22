// 数据层：使用 Node 内置 node:sqlite（免编译、零依赖）
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const dbPath = process.env.DB_PATH || path.join(dataDir, 'muse.db');
const db = new DatabaseSync(dbPath);

db.exec(`PRAGMA journal_mode = WAL`);
db.exec(`PRAGMA foreign_keys = ON`);

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  nickname TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login TEXT
);

CREATE TABLE IF NOT EXISTS matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game TEXT NOT NULL,
  room_id TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  seed INTEGER NOT NULL,
  level_start INTEGER NOT NULL DEFAULT 2,
  round_no INTEGER DEFAULT 0,
  tribute TEXT,
  result TEXT
);

CREATE TABLE IF NOT EXISTS match_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seat INTEGER NOT NULL,
  user_id INTEGER,
  ai_style TEXT,
  ai_tier INTEGER,
  display_name TEXT NOT NULL,
  is_winner INTEGER DEFAULT 0,
  finish_rank INTEGER
);

CREATE TABLE IF NOT EXISTS match_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  seat INTEGER NOT NULL,
  action TEXT NOT NULL,
  payload TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_actions_match ON match_actions(match_id, seq);

CREATE TABLE IF NOT EXISTS email_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  purpose TEXT NOT NULL,        -- bind | login | reset
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_email_codes_lookup ON email_codes(email, purpose, used);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device TEXT,
  ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS suspended_rooms (
  id TEXT PRIMARY KEY,
  host_id INTEGER,
  level TEXT,
  round_no INTEGER NOT NULL DEFAULT 0,
  ai_tier INTEGER NOT NULL DEFAULT 2,
  snapshot TEXT NOT NULL,
  paused_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS match_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game TEXT NOT NULL,
  room_id TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  passed INTEGER NOT NULL DEFAULT 0,   -- 是否打通（过 A）
  final_scores TEXT,                    -- 本场每人的累计积分（JSON：seat -> score）
  players TEXT                          -- 本场参与者快照（JSON：[{seat,user_id,name}]）
);

CREATE TABLE IF NOT EXISTS rankings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(game, user_id)
);

-- 最小埋点：只存能解释核心漏斗的事件（当前仅 app_launch）。
-- uid 用内部数字 id，不存用户名/邮箱/IP；ts 为服务端 epoch ms；ver 取静态资源 ?v=；channel 仅来源标记。
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL REFERENCES users(id),
  event TEXT NOT NULL,
  ts INTEGER NOT NULL,
  ver TEXT,
  channel TEXT
);
CREATE INDEX IF NOT EXISTS idx_events_event_ts ON events(event, ts);

-- 管理员操作审计：谁、何时、对谁、做了什么。只记动作与内部 id，不存敏感内容。
CREATE TABLE IF NOT EXISTS admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  target_id INTEGER,
  detail TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_ts ON admin_audit(ts);

-- 全局公告：管理员编辑，大厅展示；只保留一条当前有效公告（id=1 覆盖更新）。
CREATE TABLE IF NOT EXISTS announcement (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  content TEXT NOT NULL,
  updated_by INTEGER NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
// 迁移：老库补列（必须放在建表之后）
try {
  const cols = db.prepare('PRAGMA table_info(users)').all();
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('avatar')) {
    db.exec("ALTER TABLE users ADD COLUMN avatar TEXT DEFAULT '0'");
    console.log('[db] 已为 users 添加 avatar 列');
  }
  if (!names.has('email')) {
    db.exec("ALTER TABLE users ADD COLUMN email TEXT");
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)");
    console.log('[db] 已为 users 添加 email 列');
  }
  if (!names.has('is_guest')) {
    db.exec("ALTER TABLE users ADD COLUMN is_guest INTEGER NOT NULL DEFAULT 0");
    console.log('[db] 已为 users 添加 is_guest 列');
  }
  // 3C-1b：酒令分经济（登录送分/押注赢输，纯账户余额，与零和对局分隔离）
  if (!names.has('jiuling')) {
    db.exec("ALTER TABLE users ADD COLUMN jiuling INTEGER NOT NULL DEFAULT 0");
    console.log('[db] 已为 users 添加 jiuling 列');
  }
  if (!names.has('last_reward_date')) {
    db.exec("ALTER TABLE users ADD COLUMN last_reward_date TEXT");
    console.log('[db] 已为 users 添加 last_reward_date 列');
  }
  // 管理员分级：role='admin' 可增减（DB 管理），'player' 为普通玩家；
  // 最高级 owner 不进 DB，走 env ADMIN_IDS 固定（见 auth.js），避免 UI 自提权。
  if (!names.has('role')) {
    db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'player'");
    console.log('[db] 已为 users 添加 role 列');
  }
  // 封禁：管理员可封/解封，banned=1 的账号登录与 WS 连接都被拒。
  if (!names.has('banned')) {
    db.exec("ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0");
    console.log('[db] 已为 users 添加 banned 列');
  }
} catch (e) {
  console.error('[db] 迁移失败', e.message);
}

// 迁移：牌局归因字段（AI 档位 / 局序 / 进贡牌），让对局可以按档位统计与完整回放
try {
  const has = (table, col) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
  const add = (table, col, ddl) => {
    if (!has(table, col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
      console.log(`[db] 已为 ${table} 添加 ${col} 列`);
    }
  };
  add('match_players', 'ai_tier', 'INTEGER');
  add('matches', 'round_no', 'INTEGER DEFAULT 0');
  add('matches', 'tribute', 'TEXT');
  add('matches', 'session_id', 'INTEGER');   // 所属「一场」（从2打到过A）的 id
} catch (e) {
  console.error('[db] 牌局归因字段迁移失败', e.message);
}

// 迁移：逐手决策前上下文（供多角度复盘分析）。老库无此列时补 NULL，
// 老对局回放时前端走 seed 重建路径，不依赖这一列。
try {
  const cols = db.prepare('PRAGMA table_info(match_actions)').all();
  if (!cols.some((c) => c.name === 'decision_context')) {
    db.exec('ALTER TABLE match_actions ADD COLUMN decision_context TEXT');
    console.log('[db] 已为 match_actions 添加 decision_context 列');
  }
} catch (e) {
  console.error('[db] decision_context 迁移失败', e.message);
}


/**
 * 兼容层：把 better-sqlite3 风格的 API 映射到 node:sqlite
 * 支持 db.prepare(sql).get(...) / .all(...) / .run(...)
 * 注意：node:sqlite 严格拒绝 undefined，统一转为 null
 */
const toSafe = (args) => args.map((v) => (v === undefined ? null : v));

const wrapper = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      get: (...args) => stmt.get(...toSafe(args)),
      all: (...args) => stmt.all(...toSafe(args)),
      run: (...args) => {
        const info = stmt.run(...toSafe(args));
        return {
          lastInsertRowid: info.lastInsertRowid,
          changes: info.changes,
        };
      },
    };
  },
  exec(sql) {
    return db.exec(sql);
  },
  raw: db,
};

export default wrapper;
