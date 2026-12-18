#!/usr/bin/env node
// 最小漏斗报表：只读聚合，输出 reports/funnel.md。
// 五步口径（只解释核心漏斗，不埋逐手操作）：
//   启动 → 注册/试玩 → 首局开始 → 首局完成 → 首胜　(+ D1 回访)
// 数据源全部复用现成表；新增的只有 events.app_launch（启动步）。
// 只读查询，不写业务库；不输出任何个人明细（仅聚合数）。
//
// 用法：node scripts/report-funnel.mjs
//   DB_PATH 可覆盖库路径（默认 data/muse.db）；与服务端同一库文件。

import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = join(SCRIPT_DIR, '..');
const DB_PATH = process.env.DB_PATH || join(REPO, 'data', 'muse.db');
const OUT = join(REPO, '..', 'reports', 'funnel.md');

const db = new DatabaseSync(DB_PATH, { readOnly: true });
const one = (sql, ...args) => db.prepare(sql).get(...args);

// 1) 启动：events.app_launch 去重 uid（埋点上线后才有；老库无表或上线前为 0 属正常）
const hasEvents = one(`SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='events'`).n > 0;
const launches = hasEvents
  ? one(`SELECT COUNT(DISTINCT uid) AS n FROM events WHERE event='app_launch'`).n
  : 0;
// 2) 注册/试玩：拆正式 / 游客
const usersTotal = one(`SELECT COUNT(*) AS n FROM users`).n;
const usersFormal = one(`SELECT COUNT(*) AS n FROM users WHERE is_guest=0`).n;
const usersGuest = one(`SELECT COUNT(*) AS n FROM users WHERE is_guest=1`).n;
// 3) 首局开始：每个真实玩家 user_id 至少一局 started_at
const firstStart = one(`
  SELECT COUNT(DISTINCT mp.user_id) AS n
  FROM match_players mp JOIN matches m ON m.id=mp.match_id
  WHERE mp.user_id IS NOT NULL AND m.started_at IS NOT NULL
`).n;
// 4) 首局完成：至少一局 ended_at 非空（完成口径：自然结束的对局）
const firstDone = one(`
  SELECT COUNT(DISTINCT mp.user_id) AS n
  FROM match_players mp JOIN matches m ON m.id=mp.match_id
  WHERE mp.user_id IS NOT NULL AND m.ended_at IS NOT NULL
`).n;
// 5) 首胜：至少一次 is_winner=1
const firstWin = one(`
  SELECT COUNT(DISTINCT user_id) AS n FROM match_players
  WHERE user_id IS NOT NULL AND is_winner=1
`).n;
// D1 回访：last_login 与 created_at 相隔 ≥1 天（自然日口径：日期差 ≥1）
const d1 = one(`
  SELECT COUNT(*) AS n FROM users
  WHERE last_login IS NOT NULL AND created_at IS NOT NULL
    AND julianday(last_login) - julianday(created_at) >= 1
`).n;
// 埋点生效时间：首条 app_launch 的服务端时间（epoch ms）。此前注册的用户不产生
// app_launch，导致「启动」分母偏小、后续步骤「占启动」出现 >100% 的失真数字。
const trackFirst = hasEvents
  ? one(`SELECT MIN(ts) AS t FROM events WHERE event='app_launch'`).t
  : null;
const trackStartText = trackFirst ? new Date(trackFirst).toISOString() : '无 app_launch 事件';
// 覆盖完整判据：启动去重 uid 应 ≥ 累计用户；小于即说明埋点覆盖不足。
const coverageOk = launches >= usersTotal;

// 分母失真（a > b）时返回 —，避免输出 766.7% 这类误导比例。
const pct = (a, b) => (b > 0 && a <= b ? (100 * a / b).toFixed(1) + '%' : '—');
const lines = [
  '# 掼蛋 H5 · 核心漏斗',
  '',
  `> 生成时间：${new Date().toISOString()}　库：${DB_PATH}`,
  '> 口径：启动=app_launch 去重 uid；注册/试玩=users；首局开始/完成=matches+match_players；首胜=is_winner；D1=last_login 距 created_at ≥1 自然日。',
  `> 埋点生效时间（首条 app_launch 服务端时间）：${trackStartText}。此前注册的用户不产生启动事件。`,
  '> 本报表只出聚合数，无个人明细；「占启动」列仅在启动去重 uid ≥ 累计用户时可信。',
  '',
  coverageOk ? '' : '> ⚠️ 埋点覆盖不足：启动去重 uid（' + launches + '）< 累计用户（' + usersTotal + '），「占启动」列已置为 —，请只看「占上一步」列。',
  '',
  '| 步骤 | 人数 | 占启动 | 占上一步 |',
  '|---|---:|---:|---:|',
  `| 启动 app_launch | ${launches} | 100% | — |`,
  `| 注册/试玩（累计用户） | ${usersTotal}（正式 ${usersFormal} / 游客 ${usersGuest}） | ${coverageOk ? pct(usersTotal, launches) : '—'} | — |`,
  `| 首局开始 | ${firstStart} | ${coverageOk ? pct(firstStart, launches) : '—'} | ${pct(firstStart, usersTotal)} |`,
  `| 首局完成 | ${firstDone} | ${coverageOk ? pct(firstDone, launches) : '—'} | ${pct(firstDone, firstStart)} |`,
  `| 首胜 | ${firstWin} | ${coverageOk ? pct(firstWin, launches) : '—'} | ${pct(firstWin, firstDone)} |`,
  '',
  `**D1 回访用户数**：${d1}（占累计用户 ${pct(d1, usersTotal)}）`,
  '',
];
writeFileSync(OUT, lines.join('\n'));
console.log(`漏斗报表已生成：${OUT}`);
console.log(`启动 ${launches} / 用户 ${usersTotal} / 首局开始 ${firstStart} / 首局完成 ${firstDone} / 首胜 ${firstWin} / D1 ${d1}`);
db.close();
