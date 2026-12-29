// A3 共享内核：A/B 工具的 orchestration 收敛层（纯新增，不改任何现有工具）。
//
// 设计原则（见 reports/ab-tools-convergence-a3.md §方案）：
//   1. 不重写算法：底层仍是 eval_core.mjs（seed/镜像/聚合）+ arena_core.mjs（对局物理层）。
//   2. 本文件只封装 fork / 配对 / 汇总 / 末行输出的 orchestration。
//   3. N1 末行唯一：{ games, lowWin, highWin, errs }；诊断字段不进 N1。
//   4. spec 驱动：从 dsh.experiments.json 读 pairing/readTiming/arms/selfcheck。
//   5. 方向锚点：highWin = ON 侧（保持 ab_worker.mjs 现有代码方向），lowWin = OFF 侧。
//
// 防 H6：readTiming=module-load 与 pairing=mirror-seed 组合被内核**拒绝**。
// module-load 开关把 env 定型在模块 import 时，同进程按座位切值无效 → 空对照 50%。
// 账本声明为权威：C1~C4（含 GD_V3_TRIBUTE_REUSE）等活跃实验均为 per-decision；
// 仍标 module-load 且 pairing=none 的 5 项为诊断/运维（内核不会为它们生成同进程 arm）。
// 注意：账本中 v3-history / v3-l0-post / v3-tribute-reuse 曾误标 module-load 且
// pairing=mirror-seed（H6 死开关陷阱），已按 per-decision 规整；切勿在工具侧硬覆写 readTiming
// 绕过本防线。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { fork } from 'node:child_process';
import {
  collideSeed, complementCheck, aggregate as aggregateParts,
} from './eval_core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SPEC_PATH = join(HERE, '..', 'dsh.experiments.json');

// ── spec 读取 ────────────────────────────────────────────────────
let _specCache = null;
export function loadSpec() {
  if (!_specCache) {
    _specCache = JSON.parse(readFileSync(SPEC_PATH, 'utf8'));
  }
  return _specCache;
}

// 取单个实验声明；可用 overrides 覆盖 pairing/readTiming/arms/selfcheck（工具显式传参时）。
export function getExperiment(id, overrides = {}) {
  const spec = loadSpec();
  const base = spec.experiments?.[id];
  if (!base) throw new Error(`ab_core: 未知 experiment id: ${id}`);
  return {
    ...base,
    ...overrides,
    arms: { ...(base.arms || {}), ...(overrides.arms || {}) },
    selfcheck: { ...(base.selfcheck || {}), ...(overrides.selfcheck || {}) },
  };
}

// 从 flag 名反查 experiment id（工具只给 flag 名时使用）。
export function findExperimentByFlag(flag) {
  const spec = loadSpec();
  for (const [id, e] of Object.entries(spec.experiments || {})) {
    if (e.flag === flag) return id;
  }
  return null;
}

// ── H6 防线：配对 × 读取时机合法性 ─────────────────────────────
// mirror-seed 要求同进程按座位切 env → 必须 per-decision。
// module-load + mirror-seed 一律拒绝（防 H6 复发）；two-process 允许 module-load。
export function assertPairingAllowed(exp) {
  const pairing = exp.pairing || 'none';
  const readTiming = exp.readTiming || 'per-decision';
  if (pairing === 'mirror-seed' && readTiming === 'module-load') {
    throw new Error(
      `ab_core: 拒绝 ${exp.id || exp.flag}: pairing=mirror-seed 与 readTiming=module-load 组合`
      + '（同进程切值无效，会空对照 50%；H6 防线）',
    );
  }
  return true;
}

// ── ③ 统一末行协议：唯一输出口 ─────────────────────────────────
export function emitResult({ games, lowWin, highWin, errs }, stream = process.stdout) {
  stream.write(JSON.stringify({ games, lowWin, highWin, errs }) + '\n');
}

// ── ① mirror-seed 同档碰撞 ──────────────────────────────────────
// 对应 ab_collide / ab_seedtier / ab_styleknob / tribute_ab 的配对内核。
// 与 ab_collide.runSub 逐字同口径：同一 seed 跑两镜像（ON 恒偶 / ON 恒奇），
// 探针按座位记录 flag 值，按「ON 所在侧是否获胜」归到 highWin。
//
// opts:
//   start, count           种子区间
//   seedFor(idx)           可选，默认 collideSeed(idx, tier)
//   tier, engine           传给 runGame
//   onValue, offValue      ON/OFF 的 flag 值（默认从 exp.on 与 '0'/'1' 推导）
//   applyArm(flagObj, seat, game?)  可选：自定义注入（styleTeam 等），返回 runGame 第 4/6 参覆盖
//   runGame                可选，默认动态 import arena_core.runGame
//   fixedOnEven            可选：true/false 只跑单镜像（自检用）
//   bothOld                可选：空对照（两侧同 offValue，只计偶座胜一次）
//   probe                  可选：写 flag.log 探针
//   log                    可选：外部日志数组（覆盖默认探针数组）
//   withTribute            可选：默认 false；true 时按账本 exp.tributePhase 走真实贡还链路
// 返回 { games, lowWin, highWin, errs }；highWin = ON 侧胜，lowWin = OFF 侧胜。
export async function runMirrored(exp, opts = {}) {
  assertPairingAllowed(exp);
  const {
    start = 0, count = 10, tier = 4, engine = 'v1',
    withTribute = false,
    onValue = exp.on ?? '1',
    offValue = (String(onValue) === '0' ? '1' : '0'),
    flagName = exp.flag,
    fixedOnEven = undefined, bothOld = false, probe = false,
    seedFor = (idx) => collideSeed(idx, tier),
    runGame: runGameOpt = null,
    applyArm = null,
  } = opts;

  const { runGame } = runGameOpt
    ? { runGame: runGameOpt }
    : await import('./arena_core.mjs');

  const localLog = [];
  const flagLog = opts.log || localLog;
  let lowWin = 0, highWin = 0, errs = 0;
  // 【空对照算力修复 2026-12-14】bothOld 时两侧 flag 完全相同（even=odd=offValue），
  // 跑 onEven=true / false 两次得到的是同一个 seed 的同一局棋，结果必然相同；
  // 而计分只认 onEven=true 那一次。故这里只跑一次，直接省掉一半算力。
  // 非 bothOld 的正式 A/B 必须保留 [true,false] 两次（翻座位 + 换归属才是配对镜像）。
  const assignments = bothOld
    ? [fixedOnEven === undefined ? true : fixedOnEven]
    : (fixedOnEven === undefined ? [true, false] : [fixedOnEven]);

  for (let i = 0; i < count; i++) {
    const idx = start + i;
    const seed = seedFor(idx);
    for (const onEven of assignments) {
      const even = (bothOld || !onEven) ? offValue : onValue;
      const odd = (bothOld || onEven) ? offValue : onValue;
      const flag = { flag: flagName, even, odd };
      if (probe) flag.log = flagLog;

      let r;
      if (applyArm) {
        r = applyArm({ seed, tier, engine, flag, onEven, bothOld, runGame });
      } else {
        r = runGameOpt
          ? runGame(seed, [tier, tier, tier, tier], engine, flag)
          : runGame(seed, [tier, tier, tier, tier], engine, flag, false, null, null, { withTribute });
      }
      if (!r || !r.game || r.err) { errs++; continue; }
      const w = r.game.result?.winnerSeat;
      if (w === undefined || w === null) { errs++; continue; }
      const evenWon = (w === 0 || w === 2);
      if (bothOld) {
        // 空对照：两侧同配置，只计一次「偶座胜」，避免同一枚硬币算两次。
        if (onEven) { if (evenWon) highWin++; else lowWin++; }
      } else if (evenWon === onEven) {
        highWin++;   // ON 所在侧获胜 → highWin
      } else {
        lowWin++;    // OFF 所在侧获胜 → lowWin
      }
    }
  }
  const games = highWin + lowWin;
  return { games, lowWin, highWin, errs, flagLog };
}

// ── ② two-process 隔离：两臂各 fork 一进程 ──────────────────────
// 对应 eg_worker（module-load 常量 / readTiming=module-load 场景）。
// env 在子进程 import 前写死 → 由 child 模块自行读取，内核只负责 fork + 聚合。
// opts:
//   armModule   子进程模块路径（fileURL 或绝对路径）
//   start, count, flag, onValue, offValue, procs
//   parseChild(buf) → N1（默认 JSON.parse）
//   highArm / lowArm：哪臂归 highWin（默认 'on'）
// 子进程需自行输出 N1 末行 {games,lowWin,highWin,errs}；内核按 highArm/lowArm
// 取对应侧 wins 汇总（兼容 eg_worker 臂输出 {games,wins,...} 时用 parseChild 映射）。
export async function runTwoProcess(exp, opts = {}) {
  const {
    armModule, start = 0, count = 10,
    flag = exp.flag, onValue = exp.on ?? '1',
    offValue = (String(onValue) === '0' ? '1' : '0'),
    procs = 2, extraArgs = [],
    parseChild = (buf) => JSON.parse(buf),
    highArm = 'on',
  } = opts;
  if (!armModule) throw new Error('ab_core.runTwoProcess: 缺 armModule');

  const arms = [
    { name: 'on', value: onValue },
    { name: 'off', value: offValue },
  ];
  const chunks = [];
  const per = Math.max(1, Math.ceil(count / Math.max(1, procs)));
  for (let i = 0; i < count; i += per) {
    chunks.push({ start: start + i, count: Math.min(per, count - i) });
  }

  const runOne = (arm, seg) => new Promise((res) => {
    const c = fork(armModule, [
      '--arm', arm.name, '--start', String(seg.start), '--count', String(seg.count),
      '--flag', flag, '--on', onValue, ...extraArgs,
    ], { stdio: ['ignore', 'pipe', 'ignore', 'ipc'], env: process.env });
    let buf = '';
    c.stdout.on('data', (d) => { buf += d; });
    c.on('exit', (code) => {
      if (code === 0 && buf) {
        try { res(parseChild(buf, arm)); return; } catch { /* fallthrough */ }
      }
      res({ games: 0, lowWin: 0, highWin: 0, errs: seg.count });
    });
  });

  const jobs = [];
  for (const arm of arms) for (const seg of chunks) jobs.push(runOne(arm, seg).then((r) => ({ arm: arm.name, r })));
  const all = await Promise.all(jobs);

  // 归一：子进程可能是 N1 四字段，也可能是 eg_worker 臂的 {games,wins,errs}。
  let lowWin = 0, highWin = 0, errs = 0, games = 0;
  for (const { arm, r } of all) {
    const w = r.wins ?? (arm === highArm ? r.highWin : r.lowWin) ?? 0;
    if (arm === highArm) highWin += w; else lowWin += w;
    errs += r.errs || 0;
    games += r.games || 0;
  }
  return { games, lowWin, highWin, errs };
}

// ── ④ tier-pair 跑分薄封装 ──────────────────────────────────────
// 对应 arena_core.runRange / worker.mjs / par_arena / baseline 间接路径。
// 不改这些路径；仅供新工具使用，输出已是 N1 口径。
export async function runTierPair(exp, opts = {}) {
  const { start = 0, count = 10, tiers = exp.tiers || '3,5', engine = exp.engine || 'v1' } = opts;
  const { runRange } = await import('./arena_core.mjs');
  return runRange({ start, count, tiers, engine });
}

// ── ⑤ 共享 fork 分片器 ──────────────────────────────────────────
// 把 [start,count] 切 procs 片，收集子进程 JSON 末行并 aggregate → N1。
// 不规定子进程模块格式，只要求末行 JSON 含 N1 四字段（或经 parseChild 映射）。
export function shardFork(modulePath, args, { procs = 4, start = 0, count = 10, parseChild = (b) => JSON.parse(b) } = {}) {
  const chunk = Math.max(1, Math.ceil(count / procs));
  const jobs = [];
  for (let k = 0; k < procs; k++) {
    const st = start + k * chunk;
    const ct = Math.min(chunk, count - st);
    if (ct <= 0) break;
    jobs.push(new Promise((res) => {
      const c = fork(modulePath, [...args, '--start', String(st), '--count', String(ct)], {
        stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
      });
      let buf = '';
      c.stdout.on('data', (d) => { buf += d; });
      c.on('exit', (code) => {
        if (code === 0 && buf) {
          try { res(parseChild(buf)); return; } catch { /* fallthrough */ }
        }
        res({ games: 0, lowWin: 0, highWin: 0, errs: ct });
      });
    }));
  }
  return Promise.all(jobs).then((parts) => {
    const agg = aggregateParts(parts);
    return { games: agg.games, lowWin: agg.lowWin, highWin: agg.highWin, errs: agg.errs };
  });
}

// ── ⑥ 共享自检：complementCheck + probe 判定 ────────────────────
// 阈值取 spec.selfcheck.complementBand（A1/A2 声明，默认 0.08）。
export function selfcheckFromSpec(exp, { rateA, rateB, probeA, probeB, band = null } = {}) {
  const tol = band ?? exp.selfcheck?.complementBand ?? 0.08;
  const { sum, ok: complementOk } = complementCheck(rateA, rateB, tol);
  const probeOk = probeA === undefined ? true : (probeA !== false && probeB !== false);
  return { ok: complementOk && probeOk, sum, complementOk, probeOk, band: tol };
}

// ── ⑦ B2 空对照 50% 门禁（F11）：与 selfcheckFromSpec 完全独立 ─────
// selfcheckFromSpec 只判「互补和 ≈1」（任意 p 与 1-p 都过），**不锚定 50%**，
// 因此 ON==OFF 的空对照必须另加 |rate-0.5| <= tol 断言（F11）。
// 本函数不复用 --selfcheck 的 ON≠OFF 翻转逻辑（F6：两者独立），只读 bothOld
// 产出的「偶座胜率」并锚定 0.5。tol 默认取 selfcheck.complementBand（0.08）。
export function checkControlRate(rate, exp, tol = null) {
  const band = tol ?? exp?.selfcheck?.complementBand ?? 0.08;
  const r = Number(rate);
  if (!Number.isFinite(r)) return { ok: false, rate: r, band, delta: NaN, reason: 'rate 非数值' };
  const delta = Math.abs(r - 0.5);
  return {
    ok: delta <= band,
    rate: r,
    band,
    delta,
    reason: delta <= band ? '空对照 50% 门禁通过' : '空对照胜率偏离 50% 超过阈值',
  };
}
