#!/usr/bin/env node
// v3@v1 引擎强度对比（同档 tier5 配对镜像）——专门脚本，复用 arena_core 已验证的 runGame。
//
// 为什么不套 ab_collide/ab_worker：那套是「单引擎 + flag 开关」设计，引擎对会触发
// 账本声明、引擎-flag 匹配预检等为 flag 而生的机制。本脚本直接做引擎配对，
// 自带空对照（v1@v1 应 50%）+ 归属自检（A@B/B@A 互补）。
//
// 口径（与 eval_core 配对镜像一致）：
//   - tiers 固定 [5,5,5,5]（同档，排除档次差）；
//   - engine='A@B'：偶座用 A、奇座用 B；swap 时翻转（A@B 与 B@A 互补）；
//   - v3Won = winnerIsEven(winner) === !swap（v3 归属随 swap 翻转，与 lowWon 同理）。
//
// 用法：
//   node tools/v3_vs_v1_arena.mjs --start N --count M [--json OUT] [--engine v3@v1]
//   --engine v1@v1 = 空对照（应 ~50%）；v3@v1 = 正式；v1@v3 = 归属镜像（应与 v3@v1 互补）。
//
// 依赖 env：GD_DECIDE_HOST（多机节点指向 HCX 公网；不设则 127.0.0.1）。
import { writeFileSync } from 'node:fs';
import { runGame } from './arena_core.mjs';
import { arenaSeed, isSwap, winnerIsEven } from './eval_core.mjs';

const args = process.argv.slice(2);
function arg(name, def) { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; }
const START = Number(arg('start', 0));
const COUNT = Number(arg('count', 10));
const ENGINE = arg('engine', 'v3@v1');
const OUT = arg('json', null);
const TIER = Number(arg('tier', 5));

// engine='A@B'，取 A 作为「被统计引擎」（偶座非 swap 时的持有者）
const parts = ENGINE.split('@');
const A = parts[0] || 'v1', B = parts[1] || 'v1';

let aWin = 0, bWin = 0, errs = 0, games = 0;
for (let i = 0; i < COUNT; i++) {
  const idx = START + i;
  const swap = isSwap(idx);
  const tiers = [TIER, TIER, TIER, TIER];
  const r = runGame(arenaSeed(idx, TIER, TIER), tiers, ENGINE, null, swap);
  if (!r.game || r.err) { errs++; continue; }
  const w = r.game.result?.winnerSeat;
  if (w == null) { errs++; continue; }
  // A 归属偶座（非 swap）/奇座（swap）；A 胜 = 赢家奇偶 === !swap
  const aWon = winnerIsEven(w) === !swap;
  if (aWon) aWin++; else bWin++;
  games++;
}
const rate = games ? aWin / games : null;
const out = {
  start: START, count: COUNT, engine: ENGINE, A, B, tier: TIER,
  games, aWin, bWin, errs, aRate: rate,
  // 集群 runAB 聚合口径（highWin=开启方/A 引擎、lowWin=对照方/B 引擎），与 aWin/bWin 等值
  highWin: aWin, lowWin: bWin,
  gdDecideHost: process.env.GD_DECIDE_HOST || '127.0.0.1',
  generatedAt: new Date().toISOString(),
};
if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out));
// v3 引擎的 HTTP worker 是常驻线程，不退出会阻塞 node 进程（跑完 100 对后空转）。
// 显式退出，保证分片脚本跑完一段就结束，for 循环能继续下一段。
process.exit(0);
