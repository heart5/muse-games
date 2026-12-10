#!/usr/bin/env node
// 确定性自检（铁律 11 升级配套）：证明「同 seed 连跑两次结果一致」。
//
// 背景（2026-12-06）：L0 长期宣称「确定性基线」，但实测同 seed 连跑两次
// 12/12 局不同（连胜负都翻转）——根因是决策路径读墙上时钟（机器忙闲成了
// 隐式决策输入）。L0 期间未被发现，因为治理只固化了「胜率数字」，
// 没固化「复现性」本身。本脚本就是补这个洞的机器门禁。
//
// 判定：对每组 (seed, tiers)，跑两遍完整对局，逐字节比较
//   winner / steps / history（座位+动作+牌+info）/ 各家剩余手牌 / 阶段 / 结果。
// 任何一组不一致即 FAIL。
//
// 用法:
//   node tools/check_determinism.mjs              # 默认 12 组
//   node tools/check_determinism.mjs --groups 30  # 更多样本
//   node tools/check_determinism.mjs --json
//
// 退出码 0 = 全部一致；1 = 有不一致。
//
// 注意：本脚本只覆盖「对局级复现性」。它不覆盖跨进程/跨机器
// （那由 R0 的 tree 一致 + env 核对保证）。
//
// 预算说明：默认组数刻意保守（12 组 ≈ 30~60s），可放进每次交付前的门禁。
// 大样本（90 组）用于修复期排查，不必每次跑。

import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { makeSeedRng, arenaSeed } from './eval_core.mjs';

// 与确定性基线同口径：关闭 MCTS 时间预算（消掉机器负载抖动的最后入口）
for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const GROUPS = Math.max(1, Number(arg('groups', '12')) || 12);
const AS_JSON = process.argv.includes('--json');

// 覆盖所有决策路径：低档 naive、中档启发式、高档 MCTS+信念、混合档。
const TIER_SETS = [
  [5, 3, 5, 3], [3, 5, 3, 5], [1, 2, 3, 4], [4, 4, 4, 4], [1, 1, 1, 1], [5, 5, 5, 5],
];

function runOnce(seed, tiers) {
  setRng(makeSeedRng(seed));
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: tiers[s] }));
  const game = createGame({ seed, level: '2', players });
  let steps = 0;
  while (game.phase !== PHASE.FINISHED && steps < 2000) {
    if (game.phase === PHASE.TRIBUTE) {
      const t = game.tributeTask;
      if (!t) return { err: 'tribute 无任务', steps, game };
      const r = play(game, t.from, null, 'play'); // 进贡由规则强制
      if (!r.ok) return { err: `tribute ${t.from} ${r.error}`, steps, game };
      steps++;
      continue;
    }
    const seat = game.currentSeat;
    const mv = decide(game, seat, game.players[seat].tier ?? 2);
    const r = play(game, seat, mv.cards, mv.action);
    if (!r.ok) return { err: `seat=${seat} ${mv.action} ${r.error}`, steps, game };
    steps++;
    if (r.finished) break;
  }
  return { err: null, steps, game };
}

const sig = (r) => JSON.stringify({
  err: r.err,
  steps: r.steps,
  phase: r.game?.phase,
  result: r.game?.result,
  hands: r.game?.hands?.map((h) => h.map((c) => c.id)),
  history: r.game?.history?.map((h) => ({
    seat: h.seat, action: h.action, cards: h.cards?.map((c) => c.id), info: h.info,
  })),
});

const rows = [];
for (let g = 0; g < GROUPS; g++) {
  const tiers = TIER_SETS[g % TIER_SETS.length];
  const seed = arenaSeed(g % 10, 3, 5);
  const a = runOnce(seed, tiers);
  const b = runOnce(seed, tiers);
  const sa = sig(a), sb = sig(b);
  rows.push({
    group: g, seed, tiers,
    same: sa === sb, steps: a.steps, err: a.err,
    // 首个差异定位（便于排障）
    diff: sa === sb ? null : describeDiff(a, b),
  });
}

function describeDiff(a, b) {
  const ra = a.game?.result, rb = b.game?.result;
  if (JSON.stringify(ra) !== JSON.stringify(rb)) {
    return `结果不同 ${JSON.stringify(ra)} vs ${JSON.stringify(rb)}`;
  }
  if (a.steps !== b.steps) return `步数不同 ${a.steps} vs ${b.steps}`;
  const ha = a.game?.history || [], hb = b.game?.history || [];
  for (let i = 0; i < Math.min(ha.length, hb.length); i++) {
    if (JSON.stringify(ha[i]) !== JSON.stringify(hb[i])) {
      return `第 ${i} 步分歧 seat=${ha[i].seat}`;
    }
  }
  return '末态不同（手牌/阶段）';
}

const bad = rows.filter((r) => !r.same);
const errs = rows.filter((r) => r.err);

if (AS_JSON) {
  console.log(JSON.stringify({
    ok: bad.length === 0,
    groups: GROUPS,
    consistent: GROUPS - bad.length,
    errorRuns: errs.length,
    failures: bad,
  }, null, 2));
} else {
  console.log(`确定性自检：同 seed 连跑两次（${GROUPS} 组，覆盖 naive/启发式/MCTS+信念/混合档）`);
  for (const r of rows) {
    const tag = r.same ? 'OK ' : 'BAD';
    console.log(`  ${tag} seed=${r.seed} tiers=[${r.tiers.join(',')}] steps=${r.steps}` +
      (r.diff ? `  ${r.diff}` : ''));
  }
  console.log('');
  if (bad.length) {
    console.log(`确定性自检失败：${bad.length}/${GROUPS} 组复现性不成立`);
    console.log('排查方向：决策路径里是否还有 Date.now()/performance.now() 参与判定；');
    console.log('          模块级可变的探针状态是否随调用顺序漂移。');
  } else {
    console.log(`确定性自检通过：${GROUPS}/${GROUPS} 组两次结果逐字节一致`);
  }
}
process.exit(bad.length ? 1 : 0);
