#!/usr/bin/env node
// L1-1 自检 + L1-2 扩展：三轴解耦「立框架契约」+ 零行为变化 + 覆盖真生效证明。
//
// 用法: node tools/check_style_axes.mjs [--games 4] [--upto 8] [--json]
// 退出码 0 = 全部通过；1 = 有不一致。
//
// 五组断言：
//   A) 契约口径：resolveStyleKnobs('balanced') 恒等映射（{}）；
//      未知 style 回退 balanced（返回 {}、只 warn 一次、返回新对象不共享）；
//      覆盖集键 ⊆ STYLE_KNOBS；L1-4 后 conservative 已填值（bombFloor/noise），aggressive 仍空占位。
//   B) 接口真传：decideWithAxes → decideWith（第 5 参 styleKnobs）→ engine.decide，
//      用探针引擎验证第 5 参**真的到了决策层**，不是中途丢弃。
//   C) 决策级字节一致：**同一局面对象**上，同 seed 下 4 座位 × 5 tier，
//      decideWithAxes(id,g,s,t,'balanced') 与 decideWith(id,g,s,t) 逐字节一致。
//      覆盖多个快照局面（hand 大小不同，横跨启发式/MCTS/残局分支），
//      每个局面用多个 RNG seed 重复，消耗噪声与 MCTS 随机源。
//   D) 对局级字节一致：整局全程 decideWithAxes(...,'balanced') vs 全程 decideWith，
//      动作日志 + 手牌 + 阶段 + 结果逐字节一致（两条独立对局，各自从同 seed、同 RNG 起跑）。
//   E) L1-2 覆盖真生效：E1 balanced 空覆盖 {} 逐字节一致；E2 {noise:0} 覆盖 CFG
//      原 noise=0.6 在同 seed tier1 下决策差异 >0（证明不是 no-op，全局 CFG 不变）；
//      E3 topNext 无 CFG 键 → 忽略且不影响决策。
//
// 关于「逐字节」的严谨口径：
//   引擎内部有状态兜底读取量（ai.js 里 ai_mcts.js 的 IS_STATS 全局探针、
//   belief 等跨局累积状态），真实对局里它们随局推进单调增长。因此 C 组在
//   **同一局面对象**上交错调用两条路径，才能得到可达结果的严格字节比较；
//   若用两份独立推进的对局做 C 组比较，差异来源是全局探针漂移（与风格无关）。
//   D 组因此不在两局之间插 C 组，保证两条对局走同一条探针轨迹。
//
// 零行为变化为什么必然成立：L1-1 只改 capabilities / engines/index 两个「传输层」文件，
// balanced 的覆盖集是空对象 → 决策层即使完全忽略第 5 参，结果也与旧调用路径等价。
// 注：L0 时钟修复改了 ai_mcts/belief/endgame（消除机器负载这个隐式决策输入），
// 那是独立的 L0 修复，不在 L1-1 的自检范围内。

import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, CFG } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { decideWith, decideWithAxes, registerEngine } from '../games/guandan/engines/index.js';
import {
  STYLE_KNOBS, STYLE_CFG_KNOBS, STYLE_PRESETS, resolveStyleKnobs, strengthToTier,
} from '../games/guandan/capabilities.js';
import { makeSeedRng, arenaSeed } from './eval_core.mjs';

// 与确定性基线同口径：关闭 MCTS 时间预算（arena_core 顶部同款做法），消掉机器负载抖动
for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}
const GAMES = Math.max(1, Number(arg('games', '4')) || 4);
const UPTO = Math.max(0, Number(arg('upto', '8')) || 0);
const AS_JSON = process.argv.includes('--json');

const checks = [];
const ck = (group, name, cond, detail) => checks.push({ group, name, ok: !!cond, detail: detail ?? '' });
const bytes = (v) => (v === undefined ? 'undefined' : JSON.stringify(v));

// ── A) 契约口径 ────────────────────────────────────────────────
const bal = resolveStyleKnobs('balanced');
ck('A', 'resolveStyleKnobs(balanced) === {}',
  isDeepStrictEqual(bal, {}) && Object.getPrototypeOf(bal) === Object.prototype,
  JSON.stringify(bal));
ck('A', 'resolveStyleKnobs 返回新对象（不与预设共享引用）', bal !== STYLE_PRESETS.balanced);
bal.__probe = 1;
ck('A', '改动返回对象不污染 STYLE_PRESETS.balanced',
  Object.keys(STYLE_PRESETS.balanced).length === 0);
ck('A', 'STYLE_PRESETS.balanced 是恒等映射（空对象）',
  Object.keys(STYLE_PRESETS.balanced).length === 0 && isDeepStrictEqual(STYLE_PRESETS.balanced, {}));

// 拦截 console.warn：未知 style 回退 balanced 且同一值只 warn 一次（不每帧刷屏）
const warns = [];
const realWarn = console.warn;
console.warn = (...a) => { warns.push(a.join(' ')); };
const unk1 = resolveStyleKnobs('l11_unknown_xyz');
resolveStyleKnobs('l11_unknown_xyz');
resolveStyleKnobs('l11_unknown_xyz');
const unkOther1 = resolveStyleKnobs('l11_unknown_other');
resolveStyleKnobs('l11_unknown_other');
const unkNull = resolveStyleKnobs(null);
const unkNum = resolveStyleKnobs(3);
console.warn = realWarn;
ck('A', '未知 style 回退 balanced（返回 {}）', isDeepStrictEqual(unk1, {}));
ck('A', '未知 style 同一值只 warn 一次',
  warns.filter((w) => w.includes('l11_unknown_xyz')).length === 1,
  `该值 warns=${warns.filter((w) => w.includes('l11_unknown_xyz')).length}`);
ck('A', '未知 style 不同值各自 warn 一次（按值去重，非全局只响一次）',
  isDeepStrictEqual(unkOther1, {}) && warns.filter((w) => w.includes('l11_unknown_other')).length === 1);
ck('A', '非法 style（null/数字）同样回退 {} 且不抛错',
  isDeepStrictEqual(unkNull, {}) && isDeepStrictEqual(unkNum, {}));

const knobSet = new Set(STYLE_KNOBS);
const badKeys = [];
for (const [name, preset] of Object.entries(STYLE_PRESETS)) {
  for (const k of Object.keys(preset)) if (!knobSet.has(k)) badKeys.push(`${name}.${k}`);
}
ck('A', '预设覆盖集的键 ⊆ STYLE_KNOBS', badKeys.length === 0, badKeys.join(','));
// L1-4 后（2026-12-07）：conservative 已用真人配对样本校准填值，aggressive 暂无数据仍空。
// 原「两者均空」断言已过期——这是对风格填值的验收，不是回归失败。
ck('A', 'balanced 仍恒等映射（永不动）',
  Object.keys(STYLE_PRESETS.balanced).length === 0
  && isDeepStrictEqual(resolveStyleKnobs('balanced'), {}));
ck('A', 'aggressive 仍空占位（无数据支撑，禁止猜值）',
  Object.keys(STYLE_PRESETS.aggressive).length === 0
  && isDeepStrictEqual(resolveStyleKnobs('aggressive'), {}));
ck('A', 'L1-4: conservative 已填值（bombFloor/noise 有数据支撑）',
  isDeepStrictEqual(STYLE_PRESETS.conservative, { bombFloor: 0.8, noise: 0.16 })
  && isDeepStrictEqual(resolveStyleKnobs('conservative'), { bombFloor: 0.8, noise: 0.16 }));
ck('A', 'L1-4: conservative ≠ balanced（风格真实生效）',
  !isDeepStrictEqual(resolveStyleKnobs('conservative'), resolveStyleKnobs('balanced')));

// ── B) 接口真传（探针引擎）────────────────────────────────────
const seen = [];
registerEngine({
  id: 'l11_probe',
  name: 'l11 probe',
  decide(_game, seat, tier, styleKnobs) {
    seen.push({ seat, tier, styleKnobs, argc: arguments.length });
    return { action: 'pass', reason: 'probe' };
  },
});
decideWithAxes('l11_probe', { seed: 1 }, 2, 'tier5', 'balanced');
decideWith('l11_probe', { seed: 1 }, 3, 4);
ck('B', 'decideWithAxes → engine.decide 收到第 5 参（对象，非 undefined）',
  seen.length === 2 && isDeepStrictEqual(seen[0]?.styleKnobs, {}),
  bytes(seen[0]?.styleKnobs));
ck('B', 'decideWith 省略第 5 参时为 undefined（旧调用向后兼容）',
  seen[1]?.styleKnobs === undefined);
ck('B', 'strength→tier 映射后与 seat 一起正确透传',
  seen[0]?.tier === strengthToTier('tier5') && seen[0]?.seat === 2);

// ── C) 决策级字节一致（同一局面对象，多 RNG seed）──────────────
function newGame(seed, tiers) {
  setRng(makeSeedRng(seed));
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: tiers[s] }));
  return createGame({ seed, level: '2', players });
}

// 推进 game 若干步并记录每步的动作 -> 可用于重建同局面
function advance(game, upto, actions = null) {
  let steps = 0;
  while (steps < upto && game.phase !== PHASE.FINISHED) {
    const seat = game.currentSeat;
    const mv = decide(game, seat, game.players[seat].tier ?? 2);
    const r = play(game, seat, mv.cards, mv.action);
    if (!r.ok) break;
    if (actions) actions.push({ seat, cards: mv.cards, action: mv.action });
    steps++;
    if (r.finished) break;
  }
  return steps;
}

// 重放动作序列重建局面（确定性：createGame 用 seed 洗牌，play 用纯规则）
function replay(seed, tiers, actions) {
  const g = newGame(seed, tiers);
  for (const a of actions) {
    if (g.phase !== PHASE.PLAYING) break;
    play(g, a.seat, a.cards, a.action);
  }
  return g;
}

// 两条路径各自在**独立重建的相同局面**上比较：tier4/5 的信念会把观测游标
// 写在 game 上（entry.seq），同一对象先调 A 再调 B 会让 B 看到被推进过的信念，
// 那是引擎的既有副作用，不是风格造成的。game 内含闭包无法 structuredClone，
// 所以按「同 seed + 同动作序列」重建两份局面（buildSnapshot 返回重建器）。
// L0 时钟修复后（残局节点预算 / 信念 ESS 门 / MCTS 时间预算默认关闭），
// 引擎不再读墙上时钟，tier4/5 路径同样可逐次复现 → C 组覆盖全部 5 档。
const DET_TIERS = [1, 2, 3, 4, 5];
const RNG_SEEDS = [1, 2, 3, 4];
function compareSnapshot(seed, tiers, actions, id) {
  let n = 0, same = 0;
  const diffs = [];
  for (const rep of RNG_SEEDS) {
    for (let seat = 0; seat < 4; seat++) {
      const tier = tiers[seat] ?? 2;
      if (!DET_TIERS.includes(tier)) continue;
      const rngSeed = (seed * 1000 + rep * 7 + seat) >>> 0;
      setRng(makeSeedRng(rngSeed));
      const a = bytes(decideWithAxes(id, replay(seed, tiers, actions), seat, tier, 'balanced'));
      setRng(makeSeedRng(rngSeed));
      const b = bytes(decideWith(id, replay(seed, tiers, actions), seat, tier));
      n++;
      if (a === b) same++;
      else diffs.push(`rng${rep} seat${seat} tier${tier} ${a} != ${b}`);
    }
  }
  return { n, same, diffs };
}

// 快照局面集合：每种档位组合在 UPTO / UPTO+5 / UPTO+10 步处各取一个快照
const ENGINE_IDS = ['v1', 'v2'];
const TIER_SETS = [
  [1, 2, 3, 4], [2, 2, 2, 2], [3, 5, 3, 5], [5, 1, 5, 1], [4, 4, 4, 4], [1, 5, 1, 5],
];
const SEEDS = [];
for (let i = 0; i < GAMES; i++) SEEDS.push(arenaSeed(i, 3, 5));

const snapResults = [];
for (const id of ENGINE_IDS) {
  for (const tiers of TIER_SETS) {
    for (const seed of SEEDS) {
      const g0 = newGame(seed, tiers);
      const actions = [];
      advance(g0, UPTO, actions);
      snapResults.push(compareSnapshot(seed, tiers, actions, id));
      advance(g0, 5, actions);
      snapResults.push(compareSnapshot(seed, tiers, actions, id));
      // 再推 10 步：覆盖不同手牌规模（≤14 张时 tier5 信念路径可用）
      advance(g0, 10, actions);
      if (g0.phase !== PHASE.FINISHED) snapResults.push(compareSnapshot(seed, tiers, actions, id));
    }
  }
}
const snapN = snapResults.reduce((a, c) => a + c.n, 0);
const snapSame = snapResults.reduce((a, c) => a + c.same, 0);
const snapDiff = snapResults.flatMap((c) => c.diffs).slice(0, 3);
ck('C', `决策级字节一致（同一局面 · 4 座位 × tier${DET_TIERS.join('/')} × ${RNG_SEEDS.length} RNG seed × ${snapResults.length} 快照）`,
  snapSame === snapN && snapN > 0,
  `${snapSame}/${snapN}${snapDiff.length ? ` 首个差异 ${snapDiff[0]}` : ''}`);
// 测试矩阵必须覆盖全部 5 个 tier（C 组只比确定性档，D 组负责 4/5）
const coveredTiers = new Set();
for (const tiers of TIER_SETS) for (const t of tiers) coveredTiers.add(t);
ck('C', '测试矩阵覆盖全部 5 个 tier',
  [1, 2, 3, 4, 5].every((t) => coveredTiers.has(t)), [...coveredTiers].sort().join(','));

// ── D) 对局级字节一致（两条独立对局同轨迹）──────────────────
function runFullGame(seed, tiers, useAxes, engineId) {
  const game = newGame(seed, tiers);
  let steps = 0;
  while (game.phase !== PHASE.FINISHED && steps < 2000) {
    if (game.phase === PHASE.TRIBUTE) {
      const t = game.tributeTask;
      const hand = t ? (game.hands[t.from] || []) : [];
      if (!t || !hand.length) return { err: `tribute 无任务或手牌空 from=${t?.from}`, game, steps };
      // 贡还阶段同样走被测接口；进贡=规则强制（cardId=null 交给 play 内置）
      const mv = useAxes
        ? decideWithAxes(engineId, game, t.from, game.players[t.from].tier, 'balanced')
        : decideWith(engineId, game, t.from, game.players[t.from].tier);
      const cardId = t.kind === 'return' ? (mv?.cards?.[0]?.id ?? null) : null;
      const r = play(game, t.from, cardId, 'play');
      if (!r.ok) return { err: `tribute ${t.from} ${r.error}`, game, steps };
      steps++;
      continue;
    }
    const seat = game.currentSeat;
    const mv = useAxes
      ? decideWithAxes(engineId, game, seat, game.players[seat].tier, 'balanced')
      : decideWith(engineId, game, seat, game.players[seat].tier);
    const r = play(game, seat, mv.cards, mv.action);
    if (!r.ok) return { err: `seat=${seat} ${mv.action} ${r.error}`, game, steps };
    steps++;
    if (r.finished) break;
  }
  return { game, steps, err: null };
}

const sig = (r) => bytes({
  err: r.err, steps: r.steps, phase: r.game?.phase, result: r.game?.result,
  history: r.game?.history?.map((h) => ({
    seat: h.seat, action: h.action, cards: h.cards?.map((c) => c.id), info: h.info,
  })),
  hands: r.game?.hands?.map((h) => h.map((c) => c.id)),
});

const fullResults = [];
for (const id of ENGINE_IDS) {
  for (const tiers of TIER_SETS) {
    for (const seed of SEEDS) {
      const A = runFullGame(seed, tiers, true, id);
      const B = runFullGame(seed, tiers, false, id);
      fullResults.push({ id, tiers, seed, a: sig(A), b: sig(B), steps: A.steps, err: A.err });
    }
  }
}
const fullBad = fullResults.filter((x) => x.a !== x.b);
const fullErr = fullResults.filter((x) => x.err);
const avgSteps = fullResults.reduce((a, x) => a + x.steps, 0) / fullResults.length;
ck('D', `对局级字节一致（${ENGINE_IDS.length} 引擎 × ${TIER_SETS.length} 档位组合 × ${SEEDS.length} seed = ${fullResults.length} 条）`,
  fullBad.length === 0 && fullErr.length === 0,
  fullBad.length
    ? `不一致 ${fullBad.slice(0, 1).map((x) => `${x.id} ${x.tiers.join('/')} seed${x.seed}`).join()}`
    : `${fullResults.length}/${fullResults.length}`);
ck('D', '样本非空（每局完成、平均步数 > 40）',
  fullErr.length === 0 && avgSteps > 40, `平均步数 ${avgSteps.toFixed(1)}`);

// ── E) L1-2 决策层真消费 styleKnobs ───────────────────────────
//   E1) balanced（styleKnobs={}）下，decideWithAxes(...,'balanced') 与
//       decideWith 不传覆盖集仍逐字节一致（C/D 已覆盖，这里在决策层再确认一次）。
//   E2) 覆盖真的影响决策：同 seed 下 tier1 用 {noise:0} 覆盖 CFG 原 noise=0.6，
//       决策差异数必须 >0（证明覆盖不是 no-op）。用多 seed × 多局面 × 4 座位累积。
//   注意：game 含闭包不能 structuredClone，沿用 C 组的「同 seed + 同动作序列重建」口径。

// E1: {} 显式空覆盖 = 无覆盖（局部 cfg 等于原 cfg）
let e1n = 0, e1same = 0;
const e1diff = [];
for (const id of ENGINE_IDS) {
  for (const tiers of TIER_SETS) {
    for (const seed of SEEDS) {
      const g0 = newGame(seed, tiers);
      const actions = [];
      advance(g0, Math.min(UPTO + 3, 10), actions);
      for (const rep of RNG_SEEDS.slice(0, 2)) {
        for (let seat = 0; seat < 4; seat++) {
          const tier = tiers[seat] ?? 2;
          const rngSeed = (seed * 1000 + rep * 7 + seat) >>> 0;
          // replay() 内部 newGame() 会重置 RNG → 必须在 replay 之后再 setRng
          const ga = replay(seed, tiers, actions);
          setRng(makeSeedRng(rngSeed));
          const a = bytes(decideWith(id, ga, seat, tier, {}));
          const gb = replay(seed, tiers, actions);
          setRng(makeSeedRng(rngSeed));
          const b = bytes(decideWith(id, gb, seat, tier));
          e1n++;
          if (a === b) e1same++;
          else if (e1diff.length < 3) e1diff.push(`${id} seat${seat} tier${tier} ${a}!=${b}`);
        }
      }
    }
  }
}
ck('E', `balanced 空覆盖 {} 与不传覆盖逐字节一致（${e1same}/${e1n}）`,
  e1same === e1n && e1n > 0, e1diff.join('; '));

// E2: 覆盖真的影响决策——{noise:0} vs CFG 原 noise=0.6，tier1
// 探针：noise 直接参与 1 档「随机选牌」与分数扰动；覆盖成 0 必改行为。
const baseNoise = CFG[1].noise;
ck('E', 'CFG[1].noise 探针基准为 0.6（L1-2 覆盖对照前提）', baseNoise === 0.6, `noise=${baseNoise}`);

// 直接探针：同一初始局面、同一 RNG seed，tier1 原 noise=0.6 会随机挑牌，
// 覆盖 noise=0 必选最小。多 seed 累积差异数 >0 即证明覆盖真的影响决策。
let e2directN = 0, e2directDiff = 0;
const e2directSamples = [];
for (const seed of SEEDS) {
  const tiers = [1, 1, 1, 1];
  for (let rep = 0; rep < RNG_SEEDS.length; rep++) {
    for (let seat = 0; seat < 4; seat++) {
      const rngSeed = (seed * 1000 + rep * 7 + seat) >>> 0;
      const ga = replay(seed, tiers, []); // 初始局面（未走一步），noise 路径最活跃
      setRng(makeSeedRng(rngSeed));
      const a = bytes(decideWith('v1', ga, seat, 1));
      const gb = replay(seed, tiers, []);
      setRng(makeSeedRng(rngSeed));
      const b = bytes(decideWith('v1', gb, seat, 1, { noise: 0 }));
      e2directN++;
      if (a !== b) {
        e2directDiff++;
        if (e2directSamples.length < 3) e2directSamples.push(`seed${seed} seat${seat} rng${rep}: ${a} != ${b}`);
      }
    }
  }
}
let e2n = 0, e2diff = 0;
const e2samples = [];
// 只用 tier1 座位（用全 tier1 档位组合保证都有 1 档决策）
const t1Sets = TIER_SETS.filter((t) => t.includes(1));
for (const seed of SEEDS) {
  for (const tiers of t1Sets) {
    const g0 = newGame(seed, tiers);
    const actions = [];
    advance(g0, Math.min(UPTO + 5, 12), actions);
    for (let rep = 0; rep < RNG_SEEDS.length; rep++) {
      for (let seat = 0; seat < 4; seat++) {
        if (tiers[seat] !== 1) continue;
        const rngSeed = (seed * 1000 + rep * 7 + seat) >>> 0;
        // replay() 内部会重置 RNG → 必须在每次 replay 之后再 setRng
        // 原路径（CFG 原 noise=0.6）：不传覆盖
        const ga = replay(seed, tiers, actions);
        setRng(makeSeedRng(rngSeed));
        const a = bytes(decideWith('v1', ga, seat, 1));
        // 覆盖路径：noise=0（原值替换，不插值）
        const gb = replay(seed, tiers, actions);
        setRng(makeSeedRng(rngSeed));
        const b = bytes(decideWith('v1', gb, seat, 1, { noise: 0 }));
        e2n++;
        if (a !== b) {
          e2diff++;
          if (e2samples.length < 3) e2samples.push(`seed${seed} seat${seat}: ${a} != ${b}`);
        }
      }
    }
  }
}
ck('E', `覆盖真的影响决策（初始局面直接探针）：{noise:0} vs 原 0.6 差异数 >0（${e2directDiff}/${e2directN}）`,
  e2directDiff > 0, e2directDiff ? e2directSamples.join('; ') : '零差异 → 覆盖未生效（no-op）');
ck('E', `覆盖真的影响决策（推进后快照，辅助）：{noise:0} vs 原 0.6 差异数 >0（${e2diff}/${e2n}）`,
  e2diff > 0, e2diff ? e2samples.join('; ') : '零差异 → 覆盖未生效（no-op）');
// 全局 CFG 未被污染：覆盖只作用本次决策
ck('E', '覆盖后全局 CFG[1].noise 仍为 0.6（未改全局）', CFG[1].noise === 0.6, `noise=${CFG[1].noise}`);
// topNext 无 CFG 键：确认不抛错、不影响决策（本次忽略）
let e3n = 0, e3same = 0;
for (const seed of SEEDS.slice(0, 2)) {
  const tiers = [1, 2, 3, 4];
  const g0 = newGame(seed, tiers);
  const actions = [];
  advance(g0, Math.min(UPTO, 8), actions);
  for (let seat = 0; seat < 4; seat++) {
    const rngSeed = (seed * 1000 + seat) >>> 0;
    const ga = replay(seed, tiers, actions);
    setRng(makeSeedRng(rngSeed));
    const a = bytes(decideWith('v1', ga, seat, tiers[seat]));
    const gb = replay(seed, tiers, actions);
    setRng(makeSeedRng(rngSeed));
    const b = bytes(decideWith('v1', gb, seat, tiers[seat], { topNext: true }));
    e3n++;
    if (a === b) e3same++;
  }
}
ck('E', `topNext 无 CFG 键：本次忽略且不影响决策（${e3same}/${e3n}）`,
  e3same === e3n && e3n > 0);

// ── F) 单一真源（L1-2a）：旋钮清单只有 capabilities.js 一份 ─────────────
{
  const all = new Set(STYLE_KNOBS);
  const cfgKeys = [...STYLE_CFG_KNOBS];
  ck('F', 'STYLE_CFG_KNOBS 全部是 STYLE_KNOBS 的子集（不变式）',
    cfgKeys.every((k) => all.has(k)) && cfgKeys.length > 0, cfgKeys.join(','));
  ck('F', 'STYLE_CFG_KNOBS 恰好排除尚未接入 CFG 的 topNext',
    !cfgKeys.includes('topNext') && STYLE_KNOBS.includes('topNext'),
    `all=${STYLE_KNOBS.length} cfg=${cfgKeys.length}`);
  // ai.js 不许再本地硬编码这份清单：源码里不得出现 STYLE_CFG_KEYS 标识符或字面量数组。
  const aiSrc = readFileSync(new URL('../games/guandan/engines/v1/decision.js', import.meta.url), 'utf8');
  ck('F', 'ai.js 从 capabilities.js 导入清单（无本地字面量 STYLE_CFG_KEYS）',
    aiSrc.includes('STYLE_CFG_KNOBS') && !/const\s+STYLE_CFG_KEYS\s*=/.test(aiSrc)
    && !/\['bombFloor'\s*,\s*'blockAt'/.test(aiSrc));
}

// ── 输出 ──────────────────────────────────────────────────────
const bad = checks.filter((c) => !c.ok);
if (AS_JSON) {
  console.log(JSON.stringify({
    ok: !bad.length, checks,
    snapshots: { n: snapN, same: snapSame },
    fullGames: { n: fullResults.length, same: fullResults.length - fullBad.length, avgSteps },
  }, null, 2));
} else {
  console.log('L1-1 风格轴自检（三轴解耦框架契约 + 零行为变化）');
  for (const g of ['A', 'B', 'C', 'D', 'E', 'F']) {
    const list = checks.filter((c) => c.group === g);
    console.log(`  [${g}] ${list.filter((c) => c.ok).length}/${list.length}`);
    for (const c of list) console.log(`    ${c.ok ? 'OK ' : 'BAD'} ${c.name}${c.detail ? ` | ${c.detail}` : ''}`);
  }
  console.log(`\n决策级比对 ${snapSame}/${snapN}（${snapResults.length} 快照）；整局比对 ${fullResults.length - fullBad.length}/${fullResults.length}；平均步数 ${avgSteps.toFixed(1)}`);
  console.log(bad.length ? `\nL1-1 风格轴自检失败：${bad.length} 项` : `\nL1-1 风格轴自检通过：${checks.length}/${checks.length}`);
}
process.exit(bad.length ? 1 : 0);
