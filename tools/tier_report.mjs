// 按 AI 档位统计真实（人类参与）对局表现
//
// 用法:
//   node tools/tier_report.mjs [dbPath] [--since YYYY-MM-DD] [--json]
//
// 口径说明:
//   · 只统计有 ai_tier 记录的对局（2026-11-29 之后）
//   · 「真人头游率」= 该档位下，真人拿到头游的局数占比 —— 越高说明该档越好打
//   · 「AI 垫底率」= 该档 AI 拿到第 4 名的座位数占比 —— 越高说明 AI 越弱
//   · 每个比率都给 95% 置信区间（Wilson），样本不足 10 局时明确标注
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const dbPath = args.find((a) => !a.startsWith('--')) || '/home/baiyefeng/Codebase/muse-games/data/muse.db';
const sinceIdx = args.indexOf('--since');
const since = sinceIdx >= 0 ? args[sinceIdx + 1] : null;
const asJson = args.includes('--json');

const db = new DatabaseSync(dbPath, { readOnly: true });
const all = (s, ...p) => db.prepare(s).all(...p);

// Wilson 95% 置信区间
function wilson(k, n) {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const s = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - s) / d), Math.min(1, (c + s) / d)];
}
const pct = (x) => (100 * x).toFixed(1) + '%';

const where = since ? `WHERE m.started_at >= '${since.replace(/'/g, '')}'` : '';
const rows = all(`
  SELECT m.id AS match_id, m.started_at, m.round_no, m.level_start,
         p.seat, p.user_id, p.ai_tier, p.finish_rank
  FROM matches m
  JOIN match_players p ON p.match_id = m.id
  ${where}
  ORDER BY m.id, p.seat
`);

// 按对局聚合
const byMatch = new Map();
for (const r of rows) {
  if (!byMatch.has(r.match_id)) {
    byMatch.set(r.match_id, { id: r.match_id, at: r.started_at, round: r.round_no, level: r.level_start, seats: [] });
  }
  byMatch.get(r.match_id).seats.push(r);
}

const buckets = new Map();
const bucket = (tier) => {
  if (!buckets.has(tier)) {
    buckets.set(tier, {
      tier, deals: 0, dealtRounds: new Set(),
      humanDeals: 0, humanFirst: 0, humanRankSum: 0,
      aiSeats: 0, aiFirst: 0, aiLast: 0, aiRankSum: 0,
    });
  }
  return buckets.get(tier);
};

let skippedNoTier = 0;
const tierHistory = []; // 每局的主导档位，用于时间线

for (const m of byMatch.values()) {
  const aiSeats = m.seats.filter((s) => s.ai_tier != null);
  const humans = m.seats.filter((s) => s.user_id != null);
  if (!aiSeats.length) { skippedNoTier++; continue; }

  // 主导档位：该局 AI 座位里出现最多的档
  const freq = new Map();
  for (const s of aiSeats) freq.set(Number(s.ai_tier), (freq.get(Number(s.ai_tier)) || 0) + 1);
  const tier = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0];

  const b = bucket(tier);
  b.deals++;
  for (const s of aiSeats) {
    if (!s.finish_rank) continue;
    b.aiSeats++;
    b.aiRankSum += s.finish_rank;
    if (s.finish_rank === 1) b.aiFirst++;
    if (s.finish_rank === 4) b.aiLast++;
  }
  if (humans.length) {
    b.humanDeals++;
    // 真人名次取最好的那个（通常是房主）
    const ranks = humans.map((s) => s.finish_rank).filter(Boolean);
    if (ranks.length) {
      const best = Math.min(...ranks);
      b.humanRankSum += best;
      if (best === 1) b.humanFirst++;
    }
  }
  tierHistory.push({ id: m.id, at: m.at, tier, humans: humans.length });
}

const out = [...buckets.values()]
  .sort((a, b) => a.tier - b.tier)
  .map((b) => {
    const [hLo, hHi] = wilson(b.humanFirst, b.humanDeals);
    const [lLo, lHi] = wilson(b.aiLast, b.aiSeats);
    return {
      tier: b.tier,
      tierName: ['', '入门', '普通', '熟练', '高手', '大师'][b.tier] || `?${b.tier}`,
      deals: b.deals,
      humanDeals: b.humanDeals,
      humanFirstRate: b.humanDeals ? b.humanFirst / b.humanDeals : null,
      humanFirstCI: [hLo, hHi],
      humanAvgRank: b.humanDeals ? b.humanRankSum / b.humanDeals : null,
      aiSeats: b.aiSeats,
      aiAvgRank: b.aiSeats ? b.aiRankSum / b.aiSeats : null,
      aiLastRate: b.aiSeats ? b.aiLast / b.aiSeats : null,
      aiLastCI: [lLo, lHi],
      confidence: b.humanDeals >= 30 ? '够用' : b.humanDeals >= 10 ? '偏少' : '不足',
    };
  });

if (asJson) {
  console.log(JSON.stringify({ db: dbPath, since, matches: byMatch.size, skippedNoTier, tiers: out, history: tierHistory }, null, 1));
} else {
  console.log(`数据库: ${dbPath}`);
  console.log(`范围: ${since ? 'since ' + since : '全部'}　可归因对局 ${byMatch.size - skippedNoTier} 局（无档位记录 ${skippedNoTier} 局）`);
  console.log('');
  if (!out.length) {
    console.log('暂无带档位记录的对局。打几局后重跑。');
  } else {
    console.log('档位    对局  含真人  真人头游率(95%CI)        AI均名次  AI垫底率(95%CI)');
    for (const r of out) {
      const ci = `[${pct(r.humanFirstCI[0])}~${pct(r.humanFirstCI[1])}]`;
      const lci = `[${pct(r.aiLastCI[0])}~${pct(r.aiLastCI[1])}]`;
      console.log(
        `${r.tierName}(${r.tier})`.padEnd(8) +
        `${String(r.deals).padStart(4)}  ${String(r.humanDeals).padStart(5)}  ` +
        `${(r.humanFirstRate != null ? pct(r.humanFirstRate) : '-').padStart(7)} ${ci.padEnd(18)} ` +
        `${(r.aiAvgRank != null ? r.aiAvgRank.toFixed(2) : '-').padStart(7)}  ` +
        `${(r.aiLastRate != null ? pct(r.aiLastRate) : '-').padStart(7)} ${lci.padEnd(18)} ` +
        `${r.confidence}`
      );
    }
    const need = out.reduce((n, r) => n + Math.max(0, 30 - r.humanDeals), 0);
    if (need > 0) {
      console.log('');
      console.log(`提示：每档到 30 局（置信区间约 ±9%）还需约 ${need} 局。`);
    }
  }
}
