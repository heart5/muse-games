// MCTS 默认路径指纹：跨提交/跨分支比对「默认行为零漂移」。
// 口径照抄 check_determinism.mjs 的 setup，仅把决策函数换成 v2 的 decideWithMCTS。
import { createHash } from 'node:crypto';
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { CFG } from '../games/guandan/engines/shared/decision_base.js';
import { decideWithMCTS, decide } from '../games/guandan/engines/v2/base.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { makeSeedRng, arenaSeed } from './eval_core.mjs';
for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;

const TIER_SETS = [[5, 3, 5, 3], [3, 5, 3, 5], [1, 2, 3, 4], [4, 4, 4, 4], [1, 1, 1, 1], [5, 5, 5, 5]];

function runOnce(seed, tiers) {
  setRng(makeSeedRng(seed));
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: tiers[s] }));
  const game = createGame({ seed, level: '2', players });
  let steps = 0;
  while (game.phase !== PHASE.FINISHED && steps < 2000) {
    if (game.phase === PHASE.TRIBUTE) {
      const t = game.tributeTask;
      if (!t) break;
      const r = play(game, t.from, null, 'play');
      if (!r.ok) break;
      steps++; continue;
    }
    const seat = game.currentSeat;
    const tier = game.players[seat].tier ?? 2;
    // tier>=4 走 v2 MCTS，低档照 determinism 口径走普通决策
    const mv = tier >= 4 ? decideWithMCTS(game, seat, CFG[tier], tier) : decide(game, seat, tier);
    if (!mv) break;
    const r = play(game, seat, mv.action === 'pass' ? null : mv.cards, mv.action);
    if (!r.ok) break;
    steps++;
    if (r.finished) break;
  }
  return `${seed}|${game.winner}|${steps}|${JSON.stringify(game.history)}`;
}

const out = [];
for (let i = 0; i < 6; i++) out.push(runOnce(arenaSeed(i, 3, 5), TIER_SETS[i]));
console.log('FP_SHA', createHash('sha256').update(out.join('\n')).digest('hex'));
