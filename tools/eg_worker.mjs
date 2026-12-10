// 集群残局 bench worker：调度器按段调到这里；内部把段拆成 A/B 两臂，各 fork 一个子进程跑。
// 每个局面：seed 构造残局（与 tools/endgame_bench.mjs 的 makeEndgame/runFrom 同一套），
// seat0 用「求解器」或「启发式」跑到底，胜 = 最终名次前 2。
//
// 两种模式：
//   A/B 模式（--flag GD_X --on 1）：两臂都是求解器，唯一差异是环境开关 GD_X=ONV/OFFV。
//     同 seed 同局面 → 空对照（死 flag）恰 50%。A2 跟改后 GD_EG_NODE_BUDGET
//     已是决策内读（solveEndgame 每次调用读 env），两进程对它不再是硬要求；
//     保留两进程仅为兼容历史 module-load 开关（如诊断/运维项），新实验应走
//     mirror-seed 同进程碰撞（账本 per-decision + mirror-seed）。
//   结构模式（无 --flag）：A 臂=求解器，B 臂=启发式（同 seed）→ 对齐 endgame_bench 口径。
//
// 段协议：--start 段起点（局面序号） --count 局面数；worker 最后一行输出 JSON
//   {games, lowWin, highWin, errs}，调度器按段累加。games = 完成局面数（每局面两臂各跑一次）。
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const SEED_BASE = 800000;   // 与 endgame_bench.mjs 相同，结果可与单机口径对齐
const SEED_STEP = 17;

// ── 子进程模式：跑一臂，输出 JSON ──
// 用法: eg_worker.mjs --arm on|off|heur --start N --count N [--flag F --on V]
if (process.argv.includes('--arm')) {
  const arm = arg('arm', 'on');
  const start = Number(arg('start', 0));
  const count = Number(arg('count', 10));
  const flag = arg('flag', '');
  const on = arg('on', '1');
  // 臂语义：on → 求解器 + flag=ONV；off → 求解器 + flag=OFFV；heur → 启发式（结构模式 B 臂）。
  // env 在 import 前写好保留两进程兼容；GD_EG_NODE_BUDGET 现为决策内读，
  // 同进程切值也已生效（仅剩诊断/运维类 module-load 开关仍需 import 前定型）。
  const OFFV = on === '0' ? '1' : '0';
  if (flag && arm !== 'heur') process.env[flag] = arm === 'on' ? on : OFFV;
  const { createGame, play, PHASE } = await import('../games/guandan/game.js');
  const { decide, CFG } = await import('../games/guandan/engines/v1/decision.js');
  const { setRng } = await import('../games/guandan/foundation/rng.js');
  const { solveEndgame, ENDGAME_STATS } = await import('../games/guandan/foundation/endgame.js');
  const { buildDeck } = await import('../games/guandan/rules.js');
  for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;   // 确定性口径（铁律 11）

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
  function shuffle(arr, rnd) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function makeEndgame(seed) {
    const rnd = seedRng(seed);
    const deck = shuffle(buildDeck(), rnd);
    const level = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'][seed % 13];
    const myN = 4 + (seed % 5);
    const otherN = 4 + ((seed >> 2) % 9);
    let p = 0;
    const hands = [];
    hands.push(deck.slice(p, p + myN)); p += myN;
    hands.push(deck.slice(p, p + otherN)); p += otherN;
    hands.push(deck.slice(p, p + otherN)); p += otherN;
    hands.push(deck.slice(p, p + otherN)); p += otherN;
    return {
      level, hands, currentSeat: 0, lastPlay: null, lastPlaySeat: null, passCount: 0,
      seatPlays: {}, responders: new Set(), phase: PHASE.PLAYING, finished: [],
      finishRank: {}, history: [], seed,
      players: [0, 1, 2, 3].map((s) => ({ seat: s, isAI: true, tier: 3 })),
    };
  }
  function runFrom(base, seat0Solver, seed) {
    setRng(seedRng(seed));   // 两臂同随机源，结果才可比
    const g = {
      ...base,
      hands: base.hands.map((h) => h.slice()),
      finishRank: { ...base.finishRank },
      finished: base.finished.slice(),
      seatPlays: {}, responders: new Set(),
      history: base.history.slice(), result: undefined,
    };
    let steps = 0;
    while (g.phase === PHASE.PLAYING && steps < 100) {
      const seat = g.currentSeat;
      if (!(g.hands[seat] || []).length) break;
      let mv;
      if (seat === 0 && seat0Solver) {
        const eg = solveEndgame(g, 0, g.level);
        mv = eg || decide(g, 0, 3);
      } else {
        mv = decide(g, seat, 3);
      }
      const res = play(g, seat, mv.cards, mv.action);
      if (!res.ok) return { err: `${seat} ${mv.action} ${res.error}` };
      steps++;
      if (res.finished) break;
    }
    const rank = g.finishRank[0];
    return { rank, win: rank === 1 || rank === 2, steps };
  }

  // 臂已定：solver = 非 heur 臂（env 已在 import 前写好）
  const solver = arm !== 'heur';

  let wins = 0, errs = 0, stepsSum = 0;
  let solveCalls = 0, solveSolved = 0, maxMs = 0, totalMs = 0;
  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const seed = SEED_BASE + idx * SEED_STEP;
    const base = makeEndgame(seed);
    if (solver) {
      const t0 = Date.now();
      const eg = solveEndgame(base, 0, base.level);
      const ms = Date.now() - t0;
      solveCalls++;
      if (eg) { solveSolved++; totalMs += ms; maxMs = Math.max(maxMs, ms); }
    }
    const r = runFrom(base, solver, seed);
    if (r.err) { errs++; continue; }
    if (r.win) wins++;
    stepsSum += r.steps || 0;
  }
  process.stdout.write(JSON.stringify({
    games: count - errs, wins, errs,
    avgSteps: count - errs > 0 ? +(stepsSum / (count - errs)).toFixed(2) : 0,
    solve: solver ? { calls: solveCalls, solved: solveSolved, maxMs, avgMs: solveSolved ? +(totalMs / solveSolved).toFixed(1) : 0 } : null,
    gate: solver ? { calls: ENDGAME_STATS.calls, gateRejected: ENDGAME_STATS.gateRejected } : null,
  }));
  process.exit(0);
}

// ── 自检模式：验证 flag 在残局链路里真实改变行为（铁律 9）──
// 跑 K 个局面 ON 臂 vs OFF 臂，比较每局（rank, steps）：全同 = flag 不生效 → 失败。
// 结构模式（无 flag）两臂本来就该不同，直接通过。
// 输出协议与 ab_collide --selfcheck 一致：成功必须含 "SELFCHECK ✅" 且退出码 0。
if (process.argv.includes('--selfcheck')) {
  // B2：自检样本 / 自适应上限从账本声明读；CLI --games 显式覆盖。
  const { findExperimentByFlag, getExperiment } = await import('./ab_core.mjs');
  const flag = arg('flag', '');
  const sid = flag ? findExperimentByFlag(flag) : null;
  const exp = sid ? getExperiment(sid) : null;
  const sc = exp?.selfcheck || {};
  // 诊断型（minPairs=null / probe=false）：跳过归属自检并打印原因（F1）。
  if (flag && (sc.minPairs == null || sc.probe === false)) {
    console.log(`SELFCHECK 跳过：${exp?.id || flag} 为诊断型（minPairs=${sc.minPairs ?? 'null'}, probe=${sc.probe}），无归属自检契约`);
    process.exit(0);
  }
  const rawGames = arg('selfcheck-games', arg('games', null));
  const cliGames = rawGames != null ? Number(rawGames) : null;
  const K0 = cliGames ?? sc.minPairs ?? 40;   // 声明 minPairs；CLI 覆盖
  const adaptive = sc.adaptive || null;        // {until:60, trigger:'no-behavior-diff'}
  const Kmax = adaptive?.trigger === 'no-behavior-diff' ? (adaptive.until ?? K0) : K0;
  if (!flag) { console.log('SELFCHECK ✅ 结构模式（无 flag），两臂=求解器 vs 启发式，天然不同'); process.exit(0); }
  const on = arg('on', '1');
  const OFFV = on === '0' ? '1' : '0';
  const runArm = (arm, K) => new Promise((res) => {
    const c = fork(fileURLToPath(import.meta.url), [
      '--arm', arm, '--start', '0', '--count', String(K), '--flag', flag, '--on', on,
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'] });
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; });
    c.on('exit', (code) => {
      try { res(JSON.parse(buf)); } catch { res(null); }
    });
  });
  // 只比较行为字段（wins/avgSteps/solved/gateRejected），maxMs/avgMs 是计时噪声不能当判据
  const behavior = (r) => JSON.stringify([r.wins, r.avgSteps, r.solve?.solved, r.gate?.gateRejected]);
  let K = K0, a = await runArm('on', K), b = await runArm('off', K);
  if (!a || !b) { console.log('SELFCHECK ❌ 自检臂运行失败'); process.exit(1); }
  let differs = behavior(a) !== behavior(b);
  // 自适应：两臂行为全同 → 按声明 trigger 加采样到 until，再判一次。
  if (!differs && K < Kmax) {
    console.log(`EG SELFCHECK K=${K} 两臂行为全同，按声明 adaptive(${adaptive.trigger}) 加采样到 ${Kmax}...`);
    K = Kmax;
    a = await runArm('on', K); b = await runArm('off', K);
    if (!a || !b) { console.log('SELFCHECK ❌ 自检臂运行失败（自适应段）'); process.exit(1); }
    differs = behavior(a) !== behavior(b);
  }
  console.log(`EG SELFCHECK ${flag}=${on} vs ${OFFV} K=${K}（声明 minPairs=${sc.minPairs ?? 40}${cliGames != null ? ', CLI 覆盖' : ''}${K > K0 ? `, adaptive→${K}` : ''}）| ON 臂胜 ${a.wins} avgSteps ${a.avgSteps} solve ${a.solve?.solved}/${a.solve?.calls} gate拒 ${a.gate?.gateRejected} | OFF 臂胜 ${b.wins} avgSteps ${b.avgSteps} solve ${b.solve?.solved}/${b.solve?.calls} gate拒 ${b.gate?.gateRejected}`);
  console.log(differs ? 'SELFCHECK ✅ flag 在残局链路生效' : 'SELFCHECK ❌ 两臂行为全同——flag 不生效（死 flag / 不作用于残局链路）');
  process.exit(differs ? 0 : 1);
}

// ── 父进程模式：把段拆成两臂并行 ──
const start = Number(arg('start', 0));
const count = Number(arg('count', 10));
const flag = arg('flag', process.env.AB_FLAG || '');
const on = arg('on', process.env.AB_ON || '1');
const procs = Math.max(1, Number(arg('procs', 4)));   // 保留：两臂各自单进程，procs 预留分段用
if (!flag && process.env.DSH_VERBOSE) console.error('[DBG eg_worker] 结构模式（无 flag）');

function runArm(arm) {
  return new Promise((res) => {
    const c = fork(fileURLToPath(import.meta.url), [
      '--arm', arm, '--start', String(start), '--count', String(count),
      ...(flag ? ['--flag', flag, '--on', on] : []),
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'], env: process.env });
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; });
    c.on('exit', (code) => {
      if (code === 0 && buf) { try { res(JSON.parse(buf)); return; } catch { /* fallthrough */ } }
      res({ games: 0, wins: 0, errs: count });
    });
  });
}

const [hi, lo] = flag ? await Promise.all([runArm('on'), runArm('off')])
                      : await Promise.all([runArm('on'), runArm('heur')]);

process.stdout.write(JSON.stringify({
  games: Math.min(hi.games, lo.games),
  lowWin: lo.wins,
  highWin: hi.wins,
  errs: Math.max(hi.errs, lo.errs),
  detail: { high: hi, low: lo },
}) + '\n');
