// LLM 方 vs 启发式方 离线评测（异步版）
// 在 HCX 上跑（网关 8793 在 HCX 本地回环）：
//   node tools/llm_arena.mjs 2 llm,3 --debug
//   node tools/llm_arena.mjs 20 llm,3
//
// tier 'llm' 的座位用 await decideLLM（异步）；其余用 decide(game,seat,tier)。
// 混合触发（成本关键）：只有「领出」或「我方手牌≤10」才调 LLM，其余跟牌直接用 tier3。
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { decideLLM } from '../games/guandan/ai_llm.js';

const N = Number(process.argv[2] || 2);
const COMBO = (process.argv[3] || 'llm,3').toLowerCase();
const DEBUG = process.argv.includes('--debug');
const TIERS = COMBO.split(',');                 // 'llm' 或数字档位
const LLM_OPTS = {
  model: process.env.LLM_MODEL || 'deepseek-v4.1-flash',
  baseURL: process.env.LLM_BASE || 'http://127.0.0.1:8793',
  maxCandidates: 5,
  timeoutMs: 8000,
  debug: DEBUG,
};

function seedRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function runGame(seed, tiers) {
  setRng(seedRng(seed));
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: tiers[s] }));
  const game = createGame({ seed, level: 'Q', dealerSeat: seed % 4, players });
  const stat = { calls: 0, fallback: 0, llmMs: 0, steps: 0 };
  let steps = 0;
  while (game.phase === PHASE.PLAYING && steps < 2000) {
    const seat = game.currentSeat;
    const hand = game.hands[seat] || [];
    if (!hand.length) break;
    const tier = tiers[seat];
    let mv;
    if (tier === 'llm') {
      // 混合触发：领出 或 手数≤10 才调 LLM
      const trigger = !game.lastPlay || game.lastPlaySeat === seat || hand.length <= 10;
      if (trigger) {
        mv = await decideLLM(game, seat, { ...LLM_OPTS, seed });
        stat.calls++;
        stat.llmMs += mv.llmMs || 0;
        if (mv.source !== 'llm') stat.fallback++;
      } else {
        mv = decide(game, seat, 3);
      }
    } else {
      mv = decide(game, seat, Number(tier));
    }
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) return { err: `seat=${seat} ${mv.action} ${res.error}`, stat };
    steps++;
    stat.steps = steps;
    if (res.finished) break;
  }
  return { game, stat };
}

// A 队 = 座位 0/2（用 tiers[0]），B 队 = 1/3（用 tiers[1]）
async function duel(a, b, n) {
  let aWin = 0, bWin = 0, errs = 0;
  let calls = 0, fallback = 0, llmMs = 0, totalMs = 0;
  for (let i = 0; i < n; i++) {
    const swap = i % 2 === 1;
    const tiers = swap ? [b, a, b, a] : [a, b, a, b];
    const seed = 700000 + i * 13;
    const t0 = Date.now();
    const r = await runGame(seed, tiers);
    const dt = Date.now() - t0;
    totalMs += dt;
    if (!r.game || r.err) {
      errs++;
      console.log(`局${i} ERR ${r.err || 'no game'}`);
      continue;
    }
    calls += r.stat.calls;
    fallback += r.stat.fallback;
    llmMs += r.stat.llmMs;
    const w = r.game.result?.winnerSeat;
    const aSeatsAreEven = !swap;
    const winnerIsEven = (w === 0 || w === 2);
    const aWon = winnerIsEven === aSeatsAreEven;
    if (aWon) aWin++; else bWin++;
    console.log(`局${i} 胜方座位${w} ${aWon ? a.toUpperCase() : b.toUpperCase()}胜 | LLM调用${r.stat.calls} 回退${r.stat.fallback} 均${r.stat.calls ? (r.stat.llmMs / r.stat.calls).toFixed(0) : 0}ms | 耗时${(dt / 1000).toFixed(1)}s`);
  }
  const done = aWin + bWin;
  const llmSideIsA = a === 'llm';
  const llmWin = llmSideIsA ? aWin : bWin;
  return {
    aWin, bWin, errs,
    llmWin, llmTotal: done,
    winRate: done ? llmWin / done : 0,
    calls, fallback,
    fallbackRate: calls ? fallback / calls : 0,
    avgLlmMs: calls ? llmMs / calls : 0,
    avgGameMs: done ? totalMs / done : 0,
  };
}

const [a, b] = TIERS;
console.log(`LLM 方=${a} 对手=${b} 每方 ${N} 局（正反手各半）`);
console.log(`网关: ${LLM_OPTS.baseURL}  模型: ${LLM_OPTS.model}${DEBUG ? '  [DEBUG]' : ''}`);
const r = await duel(a, b, N);
console.log('\n=== 汇总 ===');
console.log(`LLM方胜率: ${(r.winRate * 100).toFixed(1)}%  (${r.llmWin}:${r.llmTotal - r.llmWin})`);
console.log(`总LLM调用: ${r.calls}  回退率: ${(r.fallbackRate * 100).toFixed(1)}%`);
console.log(`LLM平均单步: ${r.avgLlmMs.toFixed(0)}ms  平均每局: ${(r.avgGameMs / 1000).toFixed(1)}s`);
console.log(`err: ${r.errs}`);
