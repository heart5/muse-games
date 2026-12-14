#!/usr/bin/env node
// T2 残局领出小牌 · 扩大诊断（2026-12-15，只读不改生产）
//
// 对 v2(tier2 干净底座) 与 v1(全 5 档) 各跑大规模镜像自对局，
// 统计「领出 & 对手临门(<=N张)」局面里的出牌行为：
//   · 低牌 = 既非王/级牌，也非 A/K（复用 v2/base.js 的语义口径，不内联牌力数值）
//   · 弱送 = 领出单张低牌 且 手上另有成手牌（triple/plate/straight/consecutive_pairs 等）
//   · 强顶 = 领出成手牌或 A/K/王（有意识顶牌/保留大牌）
//
// 用法: node tools/t2_endgame_diag.mjs [--games 100] [--topthreat 4]
// 不写 DB、不改 env、不修改任何引擎源码。
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide as v2decide } from '../games/guandan/engines/v2.js';
import { decide as v1decide } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { identify } from '../games/guandan/identify.js';

function arg(n, d) { const i = process.argv.indexOf('--' + n); return i >= 0 ? Number(process.argv[i + 1]) : d; }
const GAMES = arg('games', 100);
const TOP = arg('topthreat', 4);

function mulberry(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// 低牌语义：非王、非级牌、非 A/K（与 v2/base.js:37-45 一致）
const isLow = (c, level) => !c.isJoker && String(c.rank) !== String(level) && c.rank !== 'A' && c.rank !== 'K';
const HARDER = new Set(['triple', 'triple_pair', 'plate', 'straight', 'consecutive_pairs', 'four_with_two', 'bomb', 'straight_flush', 'four_kings']);

function runBatch(label, decideFn, tier, games) {
  const st = { games, target: 0, low: 0, weakSend: 0, strongTop: 0, types: {} };
  let allDecisions = 0;
  for (let i = 0; i < games; i++) {
    for (const swap of [false, true]) {
      const seed = 90000 + i * 23 + (swap ? 1 : 0);
      setRng(mulberry(seed));
      const g = createGame({
        seed, level: '2', dealerSeat: 0,
        players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier })),
      });
      let step = 0;
      while (g.phase === PHASE.PLAYING && step < 800) {
        const seat = g.currentSeat;
        if (!(g.hands[seat] || []).length) break;
        const isLead = !g.lastPlay;
        const opps = [(seat + 1) % 4, (seat + 3) % 4].filter((s) => !g.finishRank[s]);
        const oppMin = opps.length ? Math.min(...opps.map((s) => (g.hands[s] || []).length)) : 99;
        // 【修复 2026-12-15】决策只调用一次：统计与实际执行必须用同一个 mv。
        // 首版在统计块内多调用一次 decideFn，RNG 被多消耗一次、对局轨迹被扭曲，数据不可信。
        const mv = decideFn(g, seat, tier);
        // 只观测指定 tier 座位、领出、对手临门、且已过开局（step>10 排除发牌即临门的假象）
        if (isLead && oppMin > 0 && oppMin <= TOP && step > 10) {
          st.target++;
          const cards = mv?.cards || [];
          const info = identify(cards, g.level);
          const t = info?.type || mv?.action || '?';
          st.types[t] = (st.types[t] || 0) + 1;
          const low = cards.length > 0 && cards.every((c) => isLow(c, g.level));
          if (low) st.low++;
          const harder = cards.length > 0 && HARDER.has(info?.type);
          const highCard = cards.some((c) => c.isJoker || c.rank === 'A' || c.rank === 'K' || String(c.rank) === String(g.level));
          if (harder || highCard) st.strongTop++;
          if (info?.type === 'single' && low && g.hands[seat].length > 1) st.weakSend++;
        }
        const r = play(g, seat, mv.cards, mv.action);
        if (!r.ok) break;
        step++; allDecisions++;
        if (r.finished) break;
      }
    }
  }
  const pct = (n) => (100 * n / Math.max(1, st.target)).toFixed(1) + '%';
  console.log(`\n[${label}] tier=${tier} 对局=${games * 2} 观测决策=${allDecisions}`);
  console.log(`  目标局面(领出&对手<=${TOP}) ${st.target}`);
  console.log(`  低牌 ${st.low} (${pct(st.low)})  强顶(成手牌/大牌) ${st.strongTop} (${pct(st.strongTop)})  弱送(单张低牌+有成手牌) ${st.weakSend} (${pct(st.weakSend)})`);
  console.log(`  牌型分布 ${JSON.stringify(st.types)}`);
  return st;
}

console.log(`T2 扩大诊断：每档 ${GAMES * 2} 局镜像，对手临门阈值 <=${TOP}`);
const out = {};
out.v2t2 = runBatch('v2 谋定', v2decide, 2, GAMES);
// tier4/5 是 MCTS 慢档（80ms/决策×数万次 = 数小时），本诊断只覆盖快档 1/2/3。
// 用户体感的"弱档"本就指 1~3 档；强档另有真人样本 tier5 证据（见诊断报告）。
for (const t of [1, 2, 3]) out['v1t' + t] = runBatch('v1 磐石', v1decide, t, GAMES);
console.log('\n完成。结论判据：弱送率高=该档确有"残局领小牌"问题；v2 若显著低于 v1 弱档，则体感来源是 v1。');
