#!/usr/bin/env node
// L1-4 离线旋钮扫描（方案 A：按样本 fork 干净子进程）
//
// 为什么用子进程：曾在线跑旋钮扫描，整局零污染 4/5 FAIL（决策触发共享状态，
// 无法用 RNG 游标回退）。这里**每条样本一个干净 fork**：子进程内对同一局面、
// 同一 RNG 起点，跑「空覆盖 + 各旋钮候选值」，输出全部动作，进程退出后状态销毁。
//
// 两个必须记住的口径（踩过坑，见 docs/guandan-l1-archive.md 踩坑 9/10）：
//   1. 必须调 decide(g, seat, tier, knobs)。decideWithCfg(cfg, knobs) 收的是已算好的 cfg，
//      **会丢弃 styleKnobs** —— 曾导致所有旋钮 Δ 恒为 0，结论全假。
//   2. 基线必须与候选同口径（tier2 空覆盖重算）。拿 tier5 建议当基线去减 tier2 候选，
//      Δ 没有意义；tier5 建议吻合率只单列参考。
//
// 用法: node tools/style_scan.mjs --in FILE [--tier 2] [--min 200] [--json]

import { readFileSync, existsSync } from 'node:fs';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { STYLE_CFG_KNOBS } from '../games/guandan/capabilities.js';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const IN = arg('in', '/tmp/style-capture.jsonl');
const MIN = Number(arg('min', 200));
const TIER = Number(arg('tier', 2));
const AS_JSON = process.argv.includes('--json');

// 候选网格：只能取自 ai.js CFG 五档实测值，禁止凭直觉扩
const GRID = {
  bombFloor: [0.10, 0.45, 0.65, 0.80],
  blockAt:   [0, 3, 4, 5],
  teamplay:  [false, true],
  thrift:    [0, 0.2],
  noise:     [0.60, 0.30, 0.16, 0.08, 0],
};

// ── 子进程：对一条样本跑空覆盖 + 全部候选 ─────────────────────────
if (process.argv.includes('--sub')) {
  const { decide } = await import('../games/guandan/engines/v1/decision.js');
  const { setRng } = await import('../games/guandan/foundation/rng.js');
  const sample = JSON.parse(process.argv[process.argv.indexOf('--sub') + 1]);
  const tier = Number(process.argv[process.argv.indexOf('--sub') + 2]);
  const parseCardId = (id) => {
    const m = /^([♦♥♣♠])(.+)_(\d)$/.exec(id || '');
    if (m) return { id, rank: m[2], suit: m[1], isJoker: false };
    if (/joker/.test(id || '')) return { id, rank: id.includes('big') ? 'joker_big' : 'joker_small', suit: '', isJoker: true };
    return { id, rank: String(id).split('_')[0], suit: '', isJoker: false };
  };
  const c = (id) => parseCardId(id);
  const rp = sample.replay;
  const g = {
    seed: rp.seed ?? 1, level: rp.level ?? '2',
    hands: (rp.hands || [rp.hand, [], [], []]).map((h) => h.map(c)),
    lastPlay: rp.lastPlay ? { cards: rp.lastPlay.cards.map(c), info: rp.lastPlay.info, seat: rp.lastPlay.seat ?? null } : null,
    lastPlaySeat: rp.lastPlaySeat ?? null,
  };
  function seededRng(seed) {
    let a = (seed >>> 0) || 1;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const actKey = (mv) => !mv ? 'null' : mv.action === 'pass' ? 'pass'
    : 'play:' + (mv.cards || []).map((x) => (typeof x === 'string' ? x : x.id)).sort().join(',');
  // 每次决策都从同一 RNG 起点；同一进程内交错跑各候选（已验证无污染）
  const run = (knobs) => {
    setRng(seededRng((g.seed || 1) + rp.seat * 7919));
    let mv = null;
    try { mv = decide(g, rp.seat, tier, knobs); } catch {}
    return actKey(mv);
  };
  const result = { baseline: run({}) };
  for (const k of STYLE_CFG_KNOBS) {
    result[k] = GRID[k].map((v) => ({
      value: v,
      action: run({ [k]: v === 'true' ? true : v === 'false' ? false : v }),
    }));
  }
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}
// ───────────────────────────────────────────────────────────────────

if (!existsSync(IN)) {
  console.error(`样本文件不存在：${IN}（先在 prod 开 GD_CAPTURE_STYLE=1 打局）`);
  process.exit(2);
}
const rows = readFileSync(IN, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
  try { return JSON.parse(l); } catch { return null; }
}).filter((r) => r && r.replay && r.humanAction && (r.roomTier ?? r.tier) === TIER);
if (!AS_JSON) console.log(`tier${TIER} 样本 ${rows.length}（门槛 ${MIN}）`);

const humanKey = (r) => r.humanAction === 'pass' ? 'pass'
  : 'play:' + [...r.humanCards].sort().join(',');
const suggKey = (r) => r.suggestedAction === 'pass' ? 'pass'
  : 'play:' + [...r.suggestedCards].sort().join(',');

function runSub(sample) {
  return new Promise((resolve) => {
    const child = fork(fileURLToPath(import.meta.url), [
      '--sub', JSON.stringify(sample), String(TIER),
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    child.on('exit', () => { try { resolve(JSON.parse(buf)); } catch { resolve(null); } });
  });
}

const results = [];
for (const r of rows) results.push(await runSub(r));
const valid = results.filter(Boolean);

// 基线 = tier2 空覆盖重算（与候选同口径）；tier5 建议吻合率单列参考
let baseHit = 0, suggHit = 0;
for (let i = 0; i < rows.length; i++) {
  if (results[i]?.baseline === humanKey(rows[i])) baseHit++;
  if (suggKey(rows[i]) === humanKey(rows[i])) suggHit++;
}
const baseline = baseHit / Math.max(1, rows.length);

const out = {
  tier: TIER, samples: rows.length, valid: valid.length, min: MIN,
  baseline: { hit: baseHit, n: rows.length, rate: baseline },
  ref_suggestion: { hit: suggHit, n: rows.length, rate: suggHit / Math.max(1, rows.length) },
  knobs: {},
};

for (const k of STYLE_CFG_KNOBS) {
  out.knobs[k] = GRID[k].map((v, vi) => {
    let hit = 0, n = 0;
    for (let i = 0; i < valid.length; i++) {
      const row = valid[i][k]?.[vi];
      if (!row) continue;
      n++;
      if (row.action === humanKey(rows[i])) hit++;
    }
    const rate = n ? hit / n : 0;
    return { value: v, hit, n, rate, delta: rate - baseline };
  });
}

if (AS_JSON) console.log(JSON.stringify(out, null, 1));
else {
  console.log(`\n基线 tier${TIER} 空覆盖重算: ${(baseline * 100).toFixed(1)}% (${baseHit}/${rows.length})`);
  console.log(`参考 服务端建议吻合率:      ${(out.ref_suggestion.rate * 100).toFixed(1)}% (${suggHit}/${rows.length})  [口径不同,不参与Δ]`);
  if (rows.length < MIN) console.log(`⚠️ 样本 ${rows.length} < 门槛 ${MIN}，仅供参考`);
  let anyDiff = false;
  for (const [k, arr] of Object.entries(out.knobs)) {
    const vals = new Set(arr.map((x) => x.rate));
    if (vals.size > 1) anyDiff = true;
    console.log(`\n[${k}]`);
    for (const row of arr) {
      const s = row.delta >= 0 ? '+' : '';
      console.log(`  ${JSON.stringify(row.value).padEnd(7)} 吻合 ${(row.rate * 100).toFixed(1)}% (${row.hit}/${row.n})  Δ${s}${(row.delta * 100).toFixed(1)}pt`);
    }
  }
  if (!anyDiff) {
    console.log('\n❌ 所有旋钮 Δ 恒为 0 —— 几乎可以确定接口用错：');
    console.log('   校准必须调 decide(g, seat, tier, knobs)，不能用 decideWithCfg（会丢弃 knobs）。');
  }
}
