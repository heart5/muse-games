#!/usr/bin/env node
// L1-4 离线旋钮扫描（方案 A：隔离子进程，彻底隔离全局状态）
//
// 为什么必须用子进程：曾在线跑旋钮扫描，整局零污染验证 4/5 FAIL（决策触发共享状态，
// 无法用 RNG 游标回退）。这里每个「样本 × 旋钮值」都在一个干净 fork 里跑：
// 重建局面 → 固定 seed RNG → decideWithCfg → 输出动作 → 进程退出，状态不跨样本。
//
// 采集端（style_capture.js）只记局面指纹 + 建议 + 真人实出，绝不调用决策函数，
// 因此 prod 常开采集是安全的（零副作用）。
//
// 用法:
//   node tools/style_scan.mjs --in /tmp/style-capture.jsonl
//   node tools/style_scan.mjs --in FILE --tier 2 --min 200 --json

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

// 子进程模式：跑一条 (样本, 旋钮, 值) 的决策
if (process.argv.includes('--sub')) {
  const { decideWithCfg, setRng, CFG } = await import('../games/guandan/ai.js');
  const sample = JSON.parse(process.argv[process.argv.indexOf('--sub') + 1]);
  const knob = process.argv[process.argv.indexOf('--sub') + 2];
  const value = process.argv[process.argv.indexOf('--sub') + 3];
  const tier = Number(process.argv[process.argv.indexOf('--sub') + 4]);
  const parseCardId = (id) => {
    const m = /^([♦♥♣♠])(.+)_(\d)$/.exec(id || '');
    if (m) return { id, rank: m[2], suit: m[1], isJoker: false };
    if (/joker/.test(id || '')) return { id, rank: id.includes('big') ? 'joker_big' : 'joker_small', suit: '', isJoker: true };
    return { id, rank: String(id).split('_')[0], suit: '', isJoker: false };
  };
  const c = (id) => parseCardId(id);
  const rp = sample.replay;
  const hands = rp.hands.map((h) => h.map(c));
  const g = {
    seed: rp.seed ?? 1, level: rp.level ?? '2', hands,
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
  setRng(seededRng((g.seed || 1) + rp.seat * 7919));
  const knobs = { [knob]: value === 'true' ? true : value === 'false' ? false : Number(value) };
  let mv = null;
  try { mv = decideWithCfg(g, rp.seat, { ...CFG[tier], mcts: false }, knobs, tier); } catch {}
  const key = !mv ? 'null' : mv.action === 'pass' ? 'pass'
    : 'play:' + (mv.cards || []).map((x) => (typeof x === 'string' ? x : x.id)).sort().join(',');
  process.stdout.write(key);
  process.exit(0);
}

if (!existsSync(IN)) {
  console.error(`样本文件不存在：${IN}（先开 GD_CAPTURE_STYLE=1 采集）`);
  process.exit(2);
}
const rows = readFileSync(IN, 'utf8').trim().split('\n').filter(Boolean).map((l) => {
  try { return JSON.parse(l); } catch { return null; }
}).filter((r) => r && r.replay && r.humanAction && (r.roomTier ?? r.tier) === TIER);
if (!AS_JSON) console.log(`tier${TIER} 样本 ${rows.length}（门槛 ${MIN}）`);

const GRID = {
  bombFloor: [0.10, 0.45, 0.65, 0.80],
  blockAt:   [0, 3, 4, 5],
  teamplay:  [false, true],
  thrift:    [0, 0.2],
  noise:     [0.60, 0.30, 0.16, 0.08, 0],
};
const humanKey = (r) => r.humanAction === 'pass' ? 'pass'
  : 'play:' + [...r.humanCards].sort().join(',');
const suggKey = (r) => r.suggestedAction === 'pass' ? 'pass'
  : 'play:' + [...r.suggestedCards].sort().join(',');

// 用子进程跑一个决策（直接 execFileSync 风格：fork + 收集 stdout）
async function runSub(sample, knob, value) {
  return new Promise((resolve) => {
    const child = fork(fileURLToPath(import.meta.url), [
      '--sub', JSON.stringify(sample), knob, String(value), String(TIER),
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; });
    child.on('exit', () => resolve(buf || 'null'));
  });
}

// 基线：真人实出 vs 服务端建议（纯记录，无子进程）
let bh = 0;
for (const r of rows) if (suggKey(r) === humanKey(r)) bh++;
const baseline = { hit: bh, n: rows.length, rate: rows.length ? bh / rows.length : 0 };

const out = { tier: TIER, samples: rows.length, min: MIN, baseline, knobs: {} };
for (const k of STYLE_CFG_KNOBS) {
  out.knobs[k] = [];
  for (const v of GRID[k]) {
    let hit = 0, n = 0;
    for (const r of rows) {
      const key = await runSub(r, k, v);   // 每个样本独立干净进程
      n++;
      if (key === humanKey(r)) hit++;
    }
    out.knobs[k].push({ value: v, hit, n, rate: n ? hit / n : 0, delta: n ? hit / n - baseline.rate : 0 });
  }
}

if (AS_JSON) console.log(JSON.stringify(out, null, 1));
else {
  console.log(`\n基线（AI建议 vs 真人）: ${(baseline.rate * 100).toFixed(1)}% (${baseline.hit}/${baseline.n})`);
  if (rows.length < MIN) console.log(`⚠️ 样本 ${rows.length} < 门槛 ${MIN}，仅供参考`);
  for (const [k, arr] of Object.entries(out.knobs)) {
    console.log(`\n[${k}]`);
    for (const row of arr) {
      const s = row.delta >= 0 ? '+' : '';
      console.log(`  ${JSON.stringify(row.value).padEnd(7)} 吻合 ${(row.rate * 100).toFixed(1)}% (${row.hit}/${row.n})  Δ${s}${(row.delta * 100).toFixed(1)}pt`);
    }
  }
}
