#!/usr/bin/env node
// 基线趋势账本：把每次 baseline 出数追加到 docs/baseline-trend.jsonl（纯追加）。
//
// 用法: node tools/baseline_trend.mjs '<baseline.mjs --json 输出>'
//   or: node tools/baseline.mjs --games 480 --json | node tools/baseline_trend.mjs
// 不做统计判断，只记录 hash→胜率→时间，替代文档里互相矛盾的多个历史数字。

import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILE = join(ROOT, 'docs/baseline-trend.jsonl');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法: node tools/baseline_trend.mjs \'<baseline.mjs --json 输出>\'');
  console.log('  或: node tools/baseline.mjs --games 480 --json | node tools/baseline_trend.mjs');
  console.log(`账本: ${FILE}`);
  process.exit(0);
}
if (process.argv.length < 3 && process.stdin.isTTY) {
  console.error('缺少输入：请给 JSON 参数或通过管道传入（--help 看用法）');
  process.exit(2);
}
const input = process.argv[2] || readFileSync(0, 'utf8');
let r;
try { r = JSON.parse(input.trim().split('\n').pop()); }
catch { console.error('无法解析 baseline JSON'); process.exit(1); }
if (!r.ok) { console.error('baseline 结果 ok=false，不记录'); process.exit(1); }
const row = {
  at: new Date().toISOString(),
  games: r.games, tiers: r.tiers, lowWinRate: r.lowWinRate,
  low: r.low, high: r.high, err: r.err,
  codeHash: r.codeHash, seconds: r.seconds,
  assert: r.assert ?? null,
};
appendFileSync(FILE, JSON.stringify(row) + '\n');
const n = existsSync(FILE) ? readFileSync(FILE, 'utf8').trim().split('\n').length : 1;
console.log(`趋势记录 +1（共 ${n} 条）：${row.at} ${row.codeHash} ${row.lowWinRate}% ${row.games}局`);
