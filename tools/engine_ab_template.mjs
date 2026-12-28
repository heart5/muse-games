#!/usr/bin/env node
// 固定种子配对镜像 A/B 模板（纯增量工具，不改动任何现有工具/生产路径）。
//
// 目标：给「引擎 A vs 引擎 B」提供可复用的 400 对口径模板，遵守治理铁律
//   7（空对照 ~50% 先行）、9（A@B/B@A 归属互补）、11（确定性自检证据）、
//   15（结构性修复与棋力实验分流）。
//
// 口径（全部复用 tools/eval_core.mjs + tools/arena_core.mjs，不重写规则）：
//   - seed = arenaSeed(idx, tier, tier)（eval_core 唯一真源，固定可复现）
//   - 每个 pair idx 跑两局配对镜像：
//       第一局 swap=isSwap(idx)      → engine="A@B"，A 持有偶座（swap 时奇座）
//       第二局 swap=!isSwap(idx)     → engine="B@A"，A/B 归属与座位同时翻转
//     两局同 seed、同 tiers=[tier,tier,tier,tier]，抵消发牌与座位先手偏差。
//   - A 是否获胜：winnerIsEven(winner) === !swap（与 v3_vs_v1_arena.mjs 同口径）。
//   - 空对照（--control empty）：A === B，同一 seed 两局按镜像应逐字节同局；
//     空对照胜率应 ~50%，同时给出逐字节一致率作为工具无偏证据。
//
// 统计：A 胜率 + Wilson 95% CI；空对照率；A@B/B@A 互补自检；确定性自检
//   （同 seed 同配置连跑两次、比较 winner/steps/history/手牌/结果逐字节一致）。
//
// 用法：
//   node tools/engine_ab_template.mjs --engine-a v3 --engine-b v2 --start 0 --count 8 \
//     --tier 5 --mirror --control empty --out /tmp/ab_smoke.json
//   集群分片（--mirror 下 count = pair 数；与 dsh.cluster.json 任务 v3ab 相同
//   argTemplate，可按段并行后汇总计数字段）。
//   大样本建议 GD_DECIDE_HOST=127.0.0.1:7101（v3 走 HCX 决策服务），并显式
//   GD_V3_HISTORY 等影响行为的 env（详见 reports/engine-ab-template-usage.md）。
//
// 退出码：0 = 全部对局完成且 err=0；1 = err>0 或 games 不足（缺局）。

import { writeFileSync } from 'node:fs';
import { runGame } from './arena_core.mjs';
import {
  arenaSeed, isSwap, winnerIsEven, complementCheck,
} from './eval_core.mjs';

const argv = process.argv.slice(2);
function arg(name, def, bool = false) {
  const i = argv.indexOf(`--${name}`);
  if (i < 0) {
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    return eq ? eq.slice(name.length + 3) : def;
  }
  if (bool) return true;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) throw new Error(`--${name} 缺少值`);
  return v;
}
function has(name) { return argv.some((a) => a === `--${name}` || a.startsWith(`--${name}=`)); }

const ENGINE_A = arg('engine-a', 'v1');
const ENGINE_B = arg('engine-b', 'v2');
const START = Number(arg('start', '0'));
const COUNT = Number(arg('count', '10'));
const TIER = Number(arg('tier', '5'));
const MIRROR = has('mirror') ? !['false', '0', 'no'].includes(String(arg('mirror', 'true', true)).toLowerCase()) : true;
const CONTROL = arg('control', 'empty');
const OUT = arg('out', null);
const DET_GROUPS = Number(arg('det-groups', String(Math.min(3, Math.max(1, COUNT)))));

if (!Number.isInteger(START) || START < 0 || !Number.isInteger(COUNT) || COUNT < 1
    || !Number.isInteger(TIER) || TIER < 1 || TIER > 5) {
  console.error('参数错误：--start/--count/--tier 需为非负整数，tier 1..5');
  process.exit(2);
}
const isControl = CONTROL === 'empty';
if (isControl && ENGINE_A !== ENGINE_B) {
  console.error('空对照要求 --engine-a === --engine-b（例如 v1@v1）');
  process.exit(2);
}

// 对局签名：确定性自检用的逐字节证据（口径同 tools/check_determinism.mjs）
function signature(r) {
  return JSON.stringify({
    err: r.err ?? null,
    steps: r.steps,
    phase: r.game?.phase,
    result: r.game?.result,
    hands: r.game?.hands?.map((h) => h.map((c) => c.id)),
    history: r.game?.history?.map((h) => ({
      seat: h.seat, action: h.action, cards: h.cards?.map((c) => c.id), info: h.info,
    })),
  });
}

// 跑一局：engine 字符串按 arena_core 约定 "A@B"，swap 决定是否翻转归属。
function playOne(seed, engA, engB, swap, tiers, diag = null) {
  const eng = engA === engB ? engA : (swap ? `${engB}@${engA}` : `${engA}@${engB}`);
  // 同引擎时传单引擎 id（arena_core 直接走 decideWith），避免引擎字符串差异；
  // 但 A 归属判定仍需 swap 翻转（见下 aWon）。
  const r = runGame(seed, tiers, eng, null, false, null, diag);
  const w = r.game?.result?.winnerSeat;
  const valid = !!(r.game && !r.err && w !== undefined && w !== null);
  const aWon = valid && (winnerIsEven(w) === !swap);
  return { r, valid, aWon, winner: w, sig: signature(r) };
}

const t0 = Date.now();
const tiers = [TIER, TIER, TIER, TIER];
const diag = { v3Fallback: {}, v3FallbackTotal: 0, gamesWithFallback: 0 }; // A1：纯观测
let pairs = 0, games = 0, aWin = 0, bWin = 0, errs = 0;
let evenAWin = 0, evenAGames = 0, oddAWin = 0, oddAGames = 0;
let controlMatches = 0, controlPairs = 0;

for (let i = 0; i < COUNT; i++) {
  const idx = START + i;
  const seed = arenaSeed(idx, TIER, TIER);
  const baseSwap = isSwap(idx);
  const legs = MIRROR ? [baseSwap, !baseSwap] : [baseSwap];
  let firstSig = null;
  for (const swap of legs) {
    const beforeFallback = diag.v3FallbackTotal;
    const one = playOne(seed, ENGINE_A, ENGINE_B, swap, tiers, diag);
    if (diag.v3FallbackTotal > beforeFallback) diag.gamesWithFallback++;
    games++;
    if (!one.valid) { errs++; continue; }
    pairs++;
    if (one.aWon) aWin++; else bWin++;
    if (!swap) { evenAGames++; if (one.aWon) evenAWin++; }
    else { oddAGames++; if (one.aWon) oddAWin++; }
    if (MIRROR) {
      if (firstSig === null) firstSig = one.sig;
      else {
        const identical = (firstSig === one.sig);
        if (isControl) {
          controlPairs++;
          if (identical) controlMatches++;
        }
      }
    }
  }
}

// Wilson 95% CI（z=1.96），比 Wald 在小样本更稳健
function wilson(k, n, z = 1.96) {
  if (!n) return null;
  const p = k / n, z2 = z * z;
  const d = 1 + z2 / n;
  const c = (p + z2 / (2 * n)) / d;
  const h = (z / d) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Number((c - h).toFixed(4)), Number((c + h).toFixed(4))];
}

const rateAeven = evenAGames ? evenAWin / evenAGames : null;
const rateAodd = oddAGames ? oddAWin / oddAGames : null;
const complement = (rateAeven != null && rateAodd != null)
  ? complementCheck(rateAeven, rateAodd, 0.15) : null;
const controlRate = isControl && games ? aWin / games : null;
const controlByteIdenticalRate = controlPairs ? controlMatches / controlPairs : null;

// 确定性自检：取前 DET_GROUPS 个种子，同 seed 同引擎配置连跑两次，逐字节比较。
const detRows = [];
for (let i = 0; i < Math.max(0, DET_GROUPS); i++) {
  const idx = START + i;
  const seed = arenaSeed(idx, TIER, TIER);
  const swap = isSwap(idx);
  const a = playOne(seed, ENGINE_A, ENGINE_B, swap, tiers);
  const b = playOne(seed, ENGINE_A, ENGINE_B, swap, tiers);
  detRows.push({ idx, seed, swap, same: a.sig === b.sig, err: a.r.err || null });
}
const detConsistent = detRows.filter((r) => r.same).length;

const aRate = games ? aWin / games : null;
const expectedGames = COUNT * (MIRROR ? 2 : 1);
const out = {
  engineA: ENGINE_A, engineB: ENGINE_B, start: START, count: COUNT, tier: TIER,
  mirror: MIRROR, control: CONTROL,
  pairs, games, expectedGames,
  aWin, bWin, errs, aRate, aRatePct: aRate == null ? null : Number((aRate * 100).toFixed(2)),
  ci95Wilson: wilson(aWin, games),
  highWin: aWin, lowWin: bWin, // 兼容 dsh.cluster.json v3ab 聚合口径
  attrAeven: { win: evenAWin, games: evenAGames, rate: rateAeven },
  attrAodd: { win: oddAWin, games: oddAGames, rate: rateAodd },
  attributionCheck: complement,
  emptyControl: isControl ? {
    rate: controlRate,
    ratePct: controlRate == null ? null : Number((controlRate * 100).toFixed(2)),
    mirroredByteIdenticalPairs: controlMatches, mirroredPairs: controlPairs,
    mirroredByteIdenticalRate: controlByteIdenticalRate,
  } : null,
  determinism: {
    groups: detRows.length, consistent: detConsistent,
    ok: detRows.length > 0 && detConsistent === detRows.length,
    rows: detRows,
  },
  gdDecideHost: process.env.GD_DECIDE_HOST || '127.0.0.1',
  gdV3History: process.env.GD_V3_HISTORY ?? 'default-on',
  gdV3Fuse: process.env.GD_V3_FUSE ?? 'default-on',
  gdFinishGuard: process.env.GD_FINISH_GUARD ?? 'default-on',
  // A1 纯观测：v3 回退原因计数与失效率。transport/fuse 高占比 = 7101 不可达，
  // 本分片属 v2@v2 伪对照，必须从有效样本中剔除（见 reports/optimization-roadmap-20261228.md D1）。
  v3Fallback: diag.v3Fallback || {},
  v3FallbackTotal: diag.v3FallbackTotal || 0,
  gamesWithFallback: diag.gamesWithFallback || 0,
  gamesWithFallbackRate: games ? Number((diag.gamesWithFallback / games).toFixed(4)) : 0,
  codeHash: 'arena_core+eval_core',
  seconds: Number(((Date.now() - t0) / 1000).toFixed(2)),
  generatedAt: new Date().toISOString(),
};
if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
// v3 HTTP worker 常驻线程不退出会阻塞 node（见 v3_vs_v1_arena.mjs 注释），显式退出。
process.exit(errs > 0 || games < expectedGames ? 1 : 0);
