#!/usr/bin/env node
// 引擎决策复现/干预通用工具（只读生产 DB；不改任何引擎代码）。
//
// 目的：把生产对局里 AI 座位「决策前的真实局面」喂回对应引擎的 decide()，
//       检验①引擎现在是否复现当初的动作（复现率），②强制干预后决策改变率。
//       这把「昏招判据」的指针从工具层判据真正落到引擎上。
//
// 归属：通用工具（tools/），按 decision_context.meta.engine 路由到 decideWith(engine,...)。
//   不进 L0 契约；不属于任何单一引擎；只消费 L0 客观能力 + engines/index 注册表。
//
// 重建方式：按 match 用 match.seed + 动作日志经 ReplayCursor 回放到目标 seq，
//   在「决策前」快照上拿真实四家手牌调 decideWith —— 不是用空手牌占位。
//
// 用法（生产机或本地有 muse.db 的环境）：
//   node tools/engine_decision_replay.mjs [dbPath] [--json OUT] [--tier 5] [--engine v2] [--limit N]
//     [--dry-run]                 只统计数据可用性
//     [--check-repro]             重跑并统计复现率
//     [--probe ENV=VAL,...]       设干预 env 后重跑，统计决策改变率（例 GD_V1_MAXSTEPS=80）
// 铁律：关闭 MCTS 时间预算，保证同 seed 可复现。
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync } from 'node:fs';
import { createReplay, ReplayCursor } from '../games/guandan/replay.js';
import { decideWith, DEFAULT_ENGINE } from '../games/guandan/engines/index.js';
import { inferLevel, inferDealer } from '../games/guandan/actions.js';

const args = process.argv.slice(2);
function opt(name, def) { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; }
const DB = args[0] && !args[0].startsWith('--') ? args[0] : 'data/muse.db';
const OUT = opt('json', null);
const TIER = opt('tier', null) != null ? Number(opt('tier')) : null;
const ENGINE = opt('engine', null);
const LIMIT = opt('limit', null) ? Number(opt('limit')) : null;
const DRY = args.includes('--dry-run');
const CHECK = args.includes('--check-repro');
const PROBE = opt('probe', null);
const MINHAND = opt('min-hand', null) ? Number(opt('min-hand')) : 0;   // 跳过手牌<=N的残局手（solveEndgame 极慢）

// 关时间预算
import { CFG as V1CFG } from '../games/guandan/engines/v1/decision.js';
for (const t of [1, 2, 3, 4, 5]) if (V1CFG[t]) V1CFG[t].mctsBudget = 1e9;

const db = new DatabaseSync(DB, { readOnly: true });
const matches = db.prepare('SELECT id,seed,level_start,result FROM matches ORDER BY id').all();
const summary = {
  db: DB, generatedAt: new Date().toISOString(), mode: DRY ? 'dry-run' : CHECK ? 'check-repro' : 'probe',
  probe: PROBE, matches: matches.length, replayed: 0, replayFailed: 0,
  aiHands: 0, byEngine: {}, byEngineTier: {}, errors: 0,
};
const samples = [];
let budget = LIMIT || Infinity;

function actionKey(a) {
  if (!a) return 'null';
  const cards = (a.cards || []).map(c => c.id || c).sort().join(',');
  return `${a.action}:${cards}`;
}
const ctxActionKey = c => `${c.action}:${(c.cardIds || []).slice().sort().join(',')}`;

for (const m of matches) {
  if (budget <= 0) break;
  const acts = db.prepare('SELECT seq,seat,action,payload,decision_context FROM match_actions WHERE match_id=? ORDER BY seq').all(m.id);
  if (!acts.length) continue;
  // 该局 AI 手的目标（seq → ctx），带 engine/tier 过滤
  const targets = new Map();
  for (const a of acts) {
    if (!a.decision_context) continue;
    let c; try { c = JSON.parse(a.decision_context); } catch { continue; }
    if (!c.meta?.isAI) continue;
    if (TIER != null && c.meta.aiTier !== TIER) continue;
    if (ENGINE && c.meta.engine !== ENGINE) continue;
    targets.set(a.seq, c);
  }
  if (!targets.size) continue;

  const level = inferLevel(acts) || String(m.level_start || 2);
  const dealer = inferDealer(acts);
  let g, byId, cursor;
  try {
    ({ game: g, byId } = createReplay({ seed: m.seed, level, dealerSeat: dealer,
      players: [0, 1, 2, 3].map(s => ({ seat: s, name: 'S' + s, isAI: true })) }));
    cursor = new ReplayCursor(g, byId, acts);
  } catch { summary.replayFailed++; continue; }

  let ok = true;
  for (let i = 0; i < acts.length; i++) {
    const a = acts[i];
    const onBefore = (ctx) => {
      const c = targets.get(a.seq);
      if (!c) return;
      if (ctx.handBefore.length <= MINHAND) return;   // 残局手跳过（诊断提速；非残局验证足够证明复现逻辑）
      summary.aiHands++;
      const e = c.meta.engine || DEFAULT_ENGINE, t = String(c.meta.aiTier ?? '?');
      summary.byEngine[e] = (summary.byEngine[e] || 0) + 1;
      const bt = e + '/t' + t;
      if (!summary.byEngineTier[bt]) summary.byEngineTier[bt] = { n: 0, repro: 0, changed: 0 };
      if (DRY) return;
      if (PROBE) for (const kv of PROBE.split(',')) { const [k, v] = kv.split('='); if (k) process.env[k] = v; }
      let mv = null;
      try { mv = decideWith(e, g, a.seat, Number(c.meta.aiTier) || 3); }
      catch { summary.errors++; return; }
      const actual = ctxActionKey(c), rerun = actionKey(mv), same = actual === rerun;
      summary.byEngineTier[bt].n++;
      if (CHECK && same) summary.byEngineTier[bt].repro++;
      if (PROBE && !same) summary.byEngineTier[bt].changed++;
      if (samples.length < 40) samples.push({
        matchId: m.id, seq: a.seq, seat: a.seat, engine: e, tier: c.meta.aiTier,
        actual, rerun, same, level: g.level, myLeft: ctx.handBefore.length,
        prev: ctx.prev ? ctx.prev.type + '/' + ctx.prev.power : null,
      });
    };
    const r = cursor.apply(a, i, onBefore);
    if (!r.ok) { ok = false; break; }
  }
  if (ok) summary.replayed++; else summary.replayFailed++;
  if (samples.length >= 40 && LIMIT && summary.aiHands >= LIMIT) break;
  if (LIMIT && summary.aiHands >= LIMIT) break;
}
summary.samples = samples;
if (OUT) writeFileSync(OUT, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
