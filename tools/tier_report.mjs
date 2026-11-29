// 按 AI 档位统计真实对局表现
// 用法: node tools/tier_report.mjs [dbPath] [--since YYYY-MM-DD]
// 关注指标：真人头游率（越高＝该档越好打）、AI 平均名次、局数
import { DatabaseSync } from 'node:sqlite';

const dbPath = process.argv[2] || '/home/baiyefeng/Codebase/muse-games/data/muse.db';
const sinceIdx = process.argv.indexOf('--since');
const since = sinceIdx > 0 ? process.argv[sinceIdx + 1] : null;

const db = new DatabaseSync(dbPath, { readOnly: true });
const all = (s, ...p) => db.prepare(s).all(...p);

const where = since ? `WHERE started_at >= '${since.replace(/'/g, '')}'` : '';
const matches = all(`SELECT id, started_at, round_no, level_start, result FROM matches ${where} ORDER BY id`);
const players = all(`SELECT match_id, seat, user_id, ai_tier, finish_rank FROM match_players`);

const byMatch = new Map();
for (const p of players) {
  if (!byMatch.has(p.match_id)) byMatch.set(p.match_id, []);
  byMatch.get(p.match_id).push(p);
}

const buckets = new Map(); // tier -> stats
const bump = (tier) => {
  if (!buckets.has(tier)) {
    buckets.set(tier, {
      tier, deals: 0, humanDeals: 0, humanFirst: 0, humanNames: 0,
      aiRankSum: 0, aiCount: 0, humanRankSum: 0,
    });
  }
  return buckets.get(tier);
};

let noTier = 0;
for (const m of matches) {
  const ps = byMatch.get(m.id) || [];
  if (!ps.length) continue;
  // 该局的主导档位（一局通常全 AI 同档）
  const tiers = ps.filter((p) => p.ai_tier != null).map((p) => Number(p.ai_tier));
  const humans = ps.filter((p) => p.user_id != null);
  if (!tiers.length) { noTier++; continue; }
  const freq = new Map();
  for (const t of tiers) freq.set(t, (freq.get(t) || 0) + 1);
  const tier = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0];

  const b = bump(tier);
  b.deals++;
  for (const p of ps) {
    if (p.ai_tier != null && p.finish_rank) {
      b.aiRankSum += p.finish_rank;
      b.aiCount++;
    }
  }
  if (humans.length) {
    b.humanDeals++;
    const best = Math.min(...humans.map((p) => p.finish_rank || 9));
    const hr = humans[0].finish_rank;
    if (hr) { b.humanRankSum += hr; }
    if (hr === 1) b.humanFirst++;
  }
}

const rows = [...buckets.values()].sort((a, b) => a.tier - b.tier);
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) + '%' : '-');

console.log(`数据库: ${dbPath}`);
console.log(`统计范围: ${since ? 'since ' + since : '全部'}  对局 ${matches.length} 局（无档位记录 ${noTier} 局）`);
console.log('');
console.log('档位  对局  含真人局  真人头游率  真人头游/局  真人平均名次/局  AI平均名次');
for (const r of rows) {
  const tierName = ['', '入门', '普通', '熟练', '高手', '大师'][r.tier] || ('?' + r.tier);
  console.log(
    `${tierName}(${r.tier})  ${String(r.deals).padStart(4)}  ${String(r.humanDeals).padStart(8)}  ` +
    `${pct(r.humanFirst, r.humanDeals).padStart(10)}  ${String(r.humanFirst + '/' + r.humanDeals).padStart(11)}  ` +
    `${(r.humanDeals ? (r.humanRankSum / r.humanDeals).toFixed(2) : '-').padStart(15)}  ` +
    `${(r.aiCount ? (r.aiRankSum / r.aiCount).toFixed(2) : '-').padStart(9)}`
  );
}
if (noTier) {
  console.log('');
  console.log(`注：${noTier} 局是 2026-11-29 之前的老对局，没有 ai_tier 字段，无法归因。`);
}
