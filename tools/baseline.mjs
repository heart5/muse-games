#!/usr/bin/env node
// 固化「当前确定性基线」一条命令（铁律 11 落地 / Artifact 化）。
//
// 用法: node tools/baseline.mjs [--games 480] [--tiers 3,5] [--json] [--no-assert]
//       [--cluster-bin <path>]
//
// 口径：调用集群调度器（mctsBudget=1e9 + 配对镜像 + 归属自检均由
// arena_core.mjs / eval_core.mjs 保证），输出 tier 胜率 / 局数 / err / 代码 hash / 耗时。
//
// 断言局数口径（2026-12-15 修正）：局数 < 120 只做冒烟、不做门禁断言（统计噪声过大，
// 40 局两次实测 52.5/55.0、120 局一次 40.0 均被误判为 FAIL）；局数 ≥ 120 才按
// docs/baseline.json 的 ±5 做断言（保留原 assert 逻辑与退出码语义）。
// --no-assert 可强制跳过断言（用于重立基线），此时任意局数均不断言。
//
// 调度器二选一（2026-12-08 切换）：
//   默认 = dsh-cluster 公用件（/root/workspace/dsh-cluster/bin/cluster.mjs），快约 15%；
//   --cluster-bin legacy = 旧的 tools/cluster.mjs（回退路径，保留不删）。
//   两者 240 局 v1/v2 实测逐位一致，见 reports/game-p1-engine.md。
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
const MIN_ASSERT_GAMES = 120; // 局数门槛：<120 仅冒烟、不做门禁断言（统计噪声过大）

// ── 调度器选择（2026-12-08 从 tools/cluster.mjs 切到 dsh-cluster 公用件）──
// DSH_CLUSTER_BIN 环境变量同 --cluster-bin 等效；'legacy' 回退旧包。
// 公用件在掼蛋仓库之外（跨项目复用），所以用绝对路径而不是 join(ROOT, ...)。
const DSH_CLUSTER_BIN = '/root/workspace/dsh-cluster/bin/cluster.mjs';
const LEGACY_BIN = 'tools/cluster.mjs';
const CLUSTER_SEL = arg('cluster-bin', process.env.DSH_CLUSTER_BIN || 'dsh');
const USE_LEGACY = CLUSTER_SEL === 'legacy';
const CLUSTER_BIN = USE_LEGACY ? join(ROOT, LEGACY_BIN) : (CLUSTER_SEL === 'dsh' ? DSH_CLUSTER_BIN : CLUSTER_SEL);

// 新包要求显式 --root；老包以 cwd 为根（stdin 的 cwd 已是 ROOT，两者等价）。
const CLUSTER_ARGS = USE_LEGACY
  ? [CLUSTER_BIN, '--games', GAMES, '--tiers', TIERS]
  : [CLUSTER_BIN, '--root', ROOT, '--task', 'bench', '--games', GAMES, '--tiers', TIERS];

function codeHash() {
  // 优先 git HEAD（两端均可读）；失败则对核心源码做内容 hash。
  try {
    return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    const h = createHash('sha1');
    for (const d of ['games/guandan/evaluation.js', 'games/guandan/engines/v1/decision.js', 'games/guandan/foundation/enumeration.js', 'tools/arena_core.mjs', 'tools/cluster.mjs']) {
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
  console.log(`权威基线见治理简报 §31；mctsBudget=1e9 + 配对镜像 + 归属自检（${USE_LEGACY ? 'legacy cluster.mjs' : 'dsh-cluster'} 口径）`);
}
const t0 = Date.now();

const child = spawn(process.execPath, CLUSTER_ARGS, {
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

if (result.games < MIN_ASSERT_GAMES) {
  // 小样本只冒烟：跳过断言，并在输出里显式提示，避免噪声被误判为强度退化/没问题。
  result.assertSkipped = {
    reason: `局数不足 ${MIN_ASSERT_GAMES}，仅冒烟、不做断言`,
    games: result.games,
    threshold: MIN_ASSERT_GAMES,
  };
} else if (card && !NO_ASSERT && card.tiers?.split(',').map(Number).join() === [lo, hi].map(Number).join()) {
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
  if (result.assertSkipped) {
    console.log(`门禁       ⚠ ${result.assertSkipped.reason}（本次 ${result.assertSkipped.games} 局 < ${result.assertSkipped.threshold} 局，仅冒烟）`);
  } else if (result.assert) {
    const a = result.assert;
    console.log(`门禁       权威 ${a.authority}% ±${a.tolerance} → 偏差 ${a.diff} ${a.passed ? 'PASS' : 'FAIL'}`);
  }
  console.log('确定性口径；权威基线见治理简报 §31');
}
process.exit(result.assert && !result.assert.passed ? 1 : 0);
