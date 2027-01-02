// 对局跑分核心：被 par_arena.mjs（本机多进程）和 cluster.mjs（跨机）共用。
// 所有对局用固定种子区间，保证可复现、可切片。

import { createGame, play, submitTribute, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { decideWith, getEngine } from '../games/guandan/engines/index.js';
// P1-2：贡还统一走 L0 入口（与线上 ws.js / engine_run.mjs 同一路径）
import { aiTributeCard } from '../games/guandan/game.js';

// 总控修复（2026-12-05）：关闭 MCTS 时间预算，确定性口径（与 baseline.mjs 一致）。
// Date.now() 兜底会让同 seed 因机器负载跑出不同世界数，破坏配对镜像可复现性。
// 历史 77% 基线与后续 51%/49% 的差异正源于此（见治理简报 §30 铁律 11）。
for (const t of [1, 2, 3, 4, 5]) {
  if (CFG[t]) CFG[t].mctsBudget = 1e9;
}
import {
  makeSeedRng as seedRng, arenaSeed, isSwap, assignTiers,
  lowWon as isLowWinner, aggregate as aggregateStats,
} from './eval_core.mjs';

/**
 * 跑一局。
 * @param seed 随机种子
 * @param tiers 四个座位的档位 [0,1,2,3]
 * @param engine 引擎 id（v1/v2）
 * @param opts 可选附加选项（默认 {}，不传时与旧路径逐字节等价）：
 *   withTribute=true 时先跑 tier1 seeding 局得 finishRank，主局经 createGame(lastResult)
 *   真实进入 PHASE.TRIBUTE（与 platform/lobby.js 生产链路一致），供 C4 贡还策略评估。
 */
export function runGame(seed, tiers, engine = 'v1', teamFlag = null, swapEngines = false, styleTeam = null, diag = null, opts = {}) {
  const withTribute = opts && opts.withTribute === true;
  // styleTeam（L1-4 单旋钮 A/B）：{ even: styleKnobs|null, odd: styleKnobs|null }
  //   —— 按座位把风格旋钮覆盖集传给 decide/decideWith 的第 5 参。
  //   省略时**完全不传**，行为与改动前逐字节一致（默认零副作用）。
  //   注意：这里传的是「覆盖集对象」，不是引擎 id，与 teamFlag 的环境变量机制互不干扰。
  const styleFor = (seat) => (styleTeam ? (seat % 2 === 0 ? styleTeam.even : styleTeam.odd) : null);
  // teamFlag: { flag:'GD_X', even:'1'|'0', odd:'1'|'0' } —— 按队伍切换任意环境变量开关（同档碰撞实验）。
  // 在每次决策前切换环境变量（引擎内部读 process.env.<flag>）。
  const setFlag = (seat) => {
    if (!teamFlag) return;
    const name = teamFlag.flag || 'GD_X';
    const v = seat % 2 === 0 ? teamFlag.even : teamFlag.odd;
    if (v === undefined) return;
    if (v === null) delete process.env[name];
    else process.env[name] = v;
    // §27 C0 自检探针：记录每次按座位写入的 flag 值，供 ab_collide --selfcheck
    // 直接验证 ON/OFF 座位归属随 swap 翻转（胜率互补 alone 抓不到「翻转失效」）。
    if (teamFlag.log) teamFlag.log.push({ seat, value: v });
  };
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: tiers[s] }));
  let lastResult = null;
  if (withTribute) {
    // seeding 局：固定种子 seed + tier1 启发式 decide，只取 finishRank 作 lastResult。
    setRng(seedRng(seed));
    const seedPlayers = [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: 1 }));
    const seeding = createGame({ seed, level: '2', dealerSeat: 0, players: seedPlayers });
    let seedSteps = 0;
    while (seeding.phase !== PHASE.FINISHED && seedSteps < 2000) {
      const s = seeding.currentSeat;
      const mv = decide(seeding, s, 1);
      const res = play(seeding, s, mv.cards, mv.action);
      if (!res.ok) return { err: `seeding seat=${s} ${mv.action} ${res.error}` };
      seedSteps++;
      if (res.finished) break;
    }
    lastResult = { ranks: seeding.finishRank };
  }
  const mainSeed = withTribute ? seed + 1 : seed;
  setRng(seedRng(mainSeed));
  const game = createGame({ seed: mainSeed, level: '2', dealerSeat: 0, players, lastResult });
  let steps = 0;
  while (game.phase !== PHASE.FINISHED && steps < 2000) {
    if (game.phase === PHASE.TRIBUTE) {
      // P1-2：贡还统一走 L0 入口（与 ws.js / engine_run.mjs 同一路径）
      const t = game.tributeTask;
      if (!t) break;
      const seat = t.from;
      // 贡还决策同样按座位切 env（per-decision 开关生效前提；C4 死开关修复）
      setFlag(seat);
      const engId = engine.includes('@')
        ? ((seat % 2 === 0) !== swapEngines ? engine.split('@')[0] : engine.split('@')[1])
        : engine;
      let card = null;
      const eng = getEngine(engId);
      if (typeof eng.decideTribute === 'function') {
        const r = eng.decideTribute(game, seat);
        card = r && r.card ? r.card : null;
      }
      if (!card) card = aiTributeCard(game, seat);
      if (!card) return { err: `tribute no card from=${seat}` };
      const res = submitTribute(game, seat, card.id);
      if (!res.ok) return { err: `tribute from=${seat} ${res.error}` };
      steps++;
      continue;
    }
    const seat = game.currentSeat;
    setFlag(seat);
    // 配对镜像：engine 形如 "A@B" → 偶数座(队A)用引擎 A，奇数座(队B)用 B；
    // 空对照用 "A@A" 验证工具无偏（R2 后不再绑定具体引擎）。
    let mv;
    if (engine.includes('@')) {
      const [engA, engB] = engine.split('@');
      // swapEngines=true 时 A/B 归属也镜像，保证同 seed 正反两局各坐一次偶/奇座位。
      const useA = (seat % 2 === 0) !== swapEngines;
      const eid = useA ? engA : engB;
      const tier = game.players[seat].tier ?? tiers[seat];
      const sk = styleFor(seat);
      mv = eid === 'v1' ? decide(game, seat, tier, sk) : decideWith(eid, game, seat, tier, sk);
    } else {
      const tier = game.players[seat].tier ?? tiers[seat];
      const sk = styleFor(seat);
      mv = engine === 'v1'
        ? decide(game, seat, tier, sk)
        : decideWith(engine, game, seat, tier, sk);
    }
    // A1 纯观测（2026-12-28）：记录 v3 回退原因分布，不进任何决策分支。
    // 仅当调用方显式传入 diag 对象时才累计，默认零开销、零行为变化。
    if (diag && mv && mv.v3Fallback) {
      diag.v3Fallback = diag.v3Fallback || {};
      const r = mv.v3Fallback;
      diag.v3Fallback[r] = (diag.v3Fallback[r] || 0) + 1;
      diag.v3FallbackTotal = (diag.v3FallbackTotal || 0) + 1;
      if (r === 'sanitize' && mv.v3SanitizeReject) {
        diag.v3SanitizeReject = diag.v3SanitizeReject || {};
        diag.v3SanitizeReject[mv.v3SanitizeReject] = (diag.v3SanitizeReject[mv.v3SanitizeReject] || 0) + 1;
      }
    }
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) return { err: `seat=${seat} ${mv.action} ${res.error}` };
    steps++;
    if (res.finished) break;
  }
  return { game, steps };
}

/**
 * 跑一段种子区间，返回聚合结果（供分片并行）。
 * @returns {{games:number, lowWin:number, highWin:number, errs:number}}
 */
export function runRange({ start = 0, count = 10, tiers = '3,5', engine = 'v1' }) {
  const [lo, hi] = String(tiers).split(',').map(Number);
  let lowWin = 0, highWin = 0, errs = 0, games = 0;
  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const swap = isSwap(idx);               // 正反手各半，抵消发牌与座位偏差
    const t = assignTiers(lo, hi, swap);
    const r = runGame(arenaSeed(idx, lo, hi), t, engine, null, swap);
    if (!r.game || r.err) { errs++; continue; }
    const w = r.game.result?.winnerSeat;
    if (w === undefined || w === null) { errs++; continue; }
    if (isLowWinner(w, swap)) lowWin++; else highWin++;
    games++;
  }
  return aggregateStats([{ games, lowWin, highWin, errs }]);
}
