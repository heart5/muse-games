#!/usr/bin/env node
// 固化「当前确定性基线」一条命令（铁律 11 落地 / Artifact 化）。
//
// 用法: node tools/baseline.mjs [--games 480] [--tiers 3,5] [--json] [--no-assert]
//
// 口径：直接调用 cluster.mjs（mctsBudget=1e9 + 配对镜像 + 归属自检均由
// arena_core.mjs / eval_core.mjs 保证），输出 tier 胜率 / 局数 / err / 代码 hash / 耗时。
// 读取 docs/baseline.json 做门禁断言（可用 --no-assert 跳过，用于重立基线）。
// 确定性口径；权威基线见治理简报 §31。

import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const GAMES = arg('games', '480');
const TIERS = arg('tiers', '3,5');
const AS_JSON = process.argv.includes('--json');
const NO_ASSERT = process.argv.includes('--no-assert');

function codeHash() {
  // 优先 git HEAD（两端均可读）；失败则对核心源码做内容 hash。
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    const h = createHash('sha1');
    for (const d of ['games/guandan/evaluation.js', 'games/guandan/ai.js', 'tools/arena_core.mjs', 'tools/cluster.mjs']) {
      try { h.update(readFileSync(join(ROOT, d))); } catch { /* 文件缺失跳过 */ }
    }
    return 'src-' + h.digest('hex').slice(0, 12);
  }
}
const HASH = codeHash();

let card = null;
try { card = JSON.parse(readFileSync(join(ROOT, 'docs/baseline.json'), 'utf8')); }
catch { /* 无基线卡时只出数、不断言 */ }

if (!AS_JSON) {
  console.log(`确定性口径基线 | games=${GAMES} tiers=${TIERS} | 代码hash=${HASH}`);
  console.log('权威基线见治理简报 §31；mctsBudget=1e9 + 配对镜像 + 归属自检（cluster.mjs 口径）');
}
const t0 = Date.now();

const child = spawn(process.execPath, [join(ROOT, 'tools/cluster.mjs'), '--games', GAMES, '--tiers', TIERS], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
});
let buf = '';
if (!AS_JSON) {
  child.stdout.on('data', (d) => { process.stdout.write(d); buf += d; });
  child.stderr.on('data', (d) => { process.stderr.write(d); });
} else {
  child.stdout.on('data', (d) => { buf += d; });
  child.stderr.on('data', () => {});
}

const code = await new Promise((res) => child.on('exit', res));
const sec = ((Date.now() - t0) / 1000).toFixed(1);
const m = buf.match(/tier(\d+) vs tier(\d+)\s+([\d.]+)%\s+(\d+):(\d+)\s+err=(\d+)/);

if (code !== 0 || !m) {
  const text = `基线出数失败：cluster 退出码 ${code}，未解析到汇总行。`;
  if (AS_JSON) console.log(JSON.stringify({ ok: false, error: text, codeHash: HASH }));
  else console.log(`\n${text}`);
  process.exit(1);
}
const [, lo, hi, rate, lowStr, highStr, errs] = m;
const low = Number(lowStr), high = Number(highStr);
const rateNum = Number(rate);
const result = {
  ok: true, games: low + high, tiers: `${lo},${hi}`,
  lowWinRate: rateNum, low, high, err: Number(errs),
  codeHash: HASH, seconds: Number(sec),
};

if (card && !NO_ASSERT && card.tiers?.split(',').map(Number).join() === [lo, hi].map(Number).join()) {
  const diff = Math.abs(rateNum - card.lowWinRate);
  result.assert = {
    authority: card.lowWinRate,
    tolerance: card.tolerancePoints,
    diff: Number(diff.toFixed(1)),
    passed: diff <= card.tolerancePoints,
  };
}

if (AS_JSON) {
  console.log(JSON.stringify(result));
} else {
  console.log(`\n=== 基线结果（确定性口径）===`);
  console.log(`对局       tier${lo} vs tier${hi}`);
  console.log(`胜率       ${rate}%（低档 ${low} : 高档 ${high}）`);
  console.log(`局数       ${low + high}`);
  console.log(`err        ${errs}`);
  console.log(`代码hash   ${HASH}`);
  console.log(`耗时       ${sec}s`);
  if (result.assert) {
    const a = result.assert;
    console.log(`门禁       权威 ${a.authority}% ±${a.tolerance} → 偏差 ${a.diff} ${a.passed ? 'PASS' : 'FAIL'}`);
  }
  console.log('确定性口径；权威基线见治理简报 §31');
}
process.exit(result.assert && !result.assert.passed ? 1 : 0);
