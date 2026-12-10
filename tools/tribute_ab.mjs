#!/usr/bin/env node
// P1 阶段 2 · 贡还上移 A/B 验证器（2026-12-07）。
//
// 与 arena_core 的区别：本工具**真跑贡还环节**（submitTribute），
// arena_core 只跑首局无贡还的 play() 路径，测不到还贡策略。
// 做法：每局先跑一局「seeding 局」产生名次 → createGame(lastResult) 进入贡还，
// 偶数座位用 L0 共享策略（ON），奇数座位用内置最小牌（OFF）。
// 配对镜像：同一 seed 跑 ON 恒偶 / ON 恒奇各一次，归属互补；
// 空对照（--selfcheck：两边都用内置）应落在 50%±3.5。
//
// 用法：node tools/tribute_ab.mjs --games 400 --tier 4
//       node tools/tribute_ab.mjs --games 40 --tier 4 --selfcheck
import { createGame, play, submitTribute, aiTributeCard, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { decideWith } from '../games/guandan/engines/index.js';
import { chooseTributeAction } from '../games/guandan/tribute.js';
import { makeSeedRng, collideSeed } from './eval_core.mjs';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const GAMES = Number(arg('games', 400));
const TIER = Number(arg('tier', 4));
// 主对局档位：贡还策略与档位无关（trib 层不读 CFG）；用 tier2 启发式跑完，避免 MCTS 拖慢 A/B。
const PLAY_TIER = Number(arg('play-tier', 2));
const ENGINE = arg('engine', 'v1');
const SELFCHECK = process.argv.includes('--selfcheck');

function seedFor(idx) { return collideSeed(idx, TIER); }

function decideMove(game, seat, tier) {
  return ENGINE === 'v1'
    ? decide(game, seat, tier)
    : decideWith(ENGINE, game, seat, tier);
}

// 跑一局完整对局（含贡还）；seeding 局只用于产生 lastResult。
// onEven: true=偶数座位用策略，奇数用内置；false 反之。
// noop: true=两边都用内置（空对照）。
function runOne(seed, onEven, noop) {
  const tiers = [PLAY_TIER, PLAY_TIER, PLAY_TIER, PLAY_TIER];
  setRng(makeSeedRng(seed));
  // 1) seeding：首局无贡还，产出名次（tier1 最快，名次只用于建立贡还任务）
  let game = createGame({ seed, level: '2', dealerSeat: 0, players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: 1 })) });
  let steps = 0;
  while (game.phase !== PHASE.FINISHED && steps < 2000) {
    const seat = game.currentSeat;
    const mv = decide(game, seat, 1);
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) return { err: `seed=${seed} seat=${seat} ${res.error}` };
    steps++;
    if (res.finished) break;
  }
  const lastResult = { ranks: game.finishRank };

  // 2) 贡还局：进入贡还，按座位切换策略
  setRng(makeSeedRng(seed + 1));
  game = createGame({ seed: seed + 1, level: '2', dealerSeat: 0, players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: PLAY_TIER })), lastResult });
  steps = 0;
  while (game.phase !== PHASE.FINISHED && steps < 3000) {
    if (game.phase === PHASE.TRIBUTE) {
      const t = game.tributeTask;
      if (!t) break;
      const seat = t.from;
      const on = !noop && ((seat % 2 === 0) === onEven);
      let card = null;
      if (on && t.kind === 'return') {
        const r = chooseTributeAction(game, seat);
        card = r && r.card ? r.card : null;
      }
      if (!card) card = aiTributeCard(game, seat); // 进贡强制 / OFF / 兜底
      if (!card) return { err: `tribute no card seed=${seed} seat=${seat}` };
      const res = submitTribute(game, seat, card.id);
      if (!res.ok) return { err: `tribute submit seed=${seed} seat=${seat} ${res.error}` };
      steps++;
      continue;
    }
    const seat = game.currentSeat;
    const mv = decideMove(game, seat, tiers[seat]);
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) return { err: `seed=${seed} seat=${seat} ${res.error}` };
    steps++;
    if (res.finished) break;
  }
  const winner = game.result?.winnerSeat;
  return winner === undefined || winner === null ? { err: `no winner seed=${seed}` } : { winner };
}

async function main() {
  let onWins = 0, offWins = 0, errs = 0;
  for (let i = 0; i < GAMES; i++) {
    const seed = seedFor(i);
    for (const onEven of [true, false]) {
      const r = await runOne(seed, onEven, SELFCHECK);
      if (r.err) { errs++; continue; }
      const evenWon = (r.winner === 0 || r.winner === 2);
      if (evenWon === onEven) onWins++; else offWins++;
    }
  }
  const total = onWins + offWins;
  const rate = total ? (onWins / total * 100).toFixed(1) : 'NA';
  console.log(`贡还策略 A/B | engine=${ENGINE} seeding-tier=${TIER}(ranks only) play-tier=${PLAY_TIER} pairs=${GAMES} (${total} games) err=${errs}`);
  console.log(`ON 胜率 ${rate}% (${onWins}:${offWins}) | ${SELFCHECK ? '空对照期望≈50%' : '正收益需 >53.5%'}`);
  // A3 步骤④：可选 --n1 追加 N1 末行（ON 侧→highWin，OFF 侧→lowWin）；默认文本口径不变。
  if (process.argv.includes('--n1')) {
    const { emitResult } = await import('./ab_core.mjs');
    emitResult({ games: total, lowWin: offWins, highWin: onWins, errs });
  }
}

main();
