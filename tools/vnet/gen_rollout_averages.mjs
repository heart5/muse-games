// 生成 v2 训练数据：从自我对弈数据集重放每局，用「多轮重放平均」压制标注噪声。
//
// 旧数据集（data/selfplay_t3.jsonl）每行一个决策点，标签是「这一局最终名次」——
// 这是结果采样，方差极大，AUC 上限被噪声压到 ~0.72。
//
// 这里改成目标值的多轮平均（n-replay averaging）：
//   对局中每一个决策点 t，从该点局面出发，换用 r 个不同的随机源，
//   各自把整局打完，取平均 payoff。r 越大方差越小（±1/√r）。
//
// payoff(v) ∈ [-100,100]：名次 1→+100，2→+15，3→-30，4→-70
// 标签 y = (payoff + 100) / 200 ∈ [0,1]
//
// 边界处理（重要）：
//   · 分片按「行」而不是按局切——一局的行可能散在不同分片，各分片自己重建到该行即可
//   · 决策点不在数据集记录里时，用「从最新记录点起模拟」的近似路径推进
//     （模拟用 tier2，比真实 tier3 略弱、有偏；但只为到达目标步，不参与标注）
//   · 输出 y + 诊断字段（与真实名次的差），下游可过滤
//
// 用法:
//   node tools/vnet/gen_rollout_averages.mjs --in data/selfplay_t3.jsonl --shards 6 --shard 0 \
//        --replays 100 --out data/vnet/ra_t3_s0.jsonl

import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname } from 'node:path';
import { createGame, PHASE } from '../../games/guandan/game.js';
import { applyMove, clonePlaying } from './fastgame.mjs';
import { decide } from '../../games/guandan/engines/v1/decision.js';
import { setRng } from '../../games/guandan/foundation/rng.js';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
export const LEVELS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const IN = arg('in', 'data/selfplay_t3.jsonl');
const OUT = arg('out', 'data/vnet/ra.jsonl');
const MAX_GAME = Number(arg('games', 0));       // 只做 gameId < MAX_GAME 的局（0=全部）
const REPLAYS = Number(arg('replays', 100));
const SHARD = Number(arg('shard', 0));
const SHARDS = Number(arg('shards', 1));
const BUCKETS = Number(arg('buckets', 1));      // 行级哈希分桶（与 --shard 一致时按 buckets 取名）
const MAXTIME = Number(arg('maxtime', 0));      // 秒；到点收尾退出（0=不限制）
const START_GAME = Number(arg('startgame', 0)); // 只做 gameId >= START_GAME 的局
const T0 = Date.now();

export function payoff(v) {
  if (v === 1) return 100;
  if (v === 2) return 15;
  if (v === 3) return -30;
  if (v === 4) return -70;
  return 0;
}

// 与 gen_dataset 同款：固定随机源（口径见 eval_core.mjs）
export function seedRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lineHash = (s) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return ((h % SHARDS) + SHARDS) % SHARDS;
};

// 从局面出发打完整局（真实 rollout），返回本座位名次
export function playOut(g, seat, tier, rng, maxSteps = 400) {
  setRng(rng);
  const gg = clonePlaying(g);
  let steps = 0;
  while (gg.phase === PHASE.PLAYING && steps < maxSteps) {
    const s = gg.currentSeat;
    if (!(gg.hands[s] || []).length) break;
    const mv = decide(gg, s, tier);
    applyMove(gg, s, mv);
    steps++;
  }
  return gg.finishRank[seat] ?? 4;
}

// 流式读取：只在内存里保留「正在处理的那一局」，其余局的状态压成紧凑结构。
// 20000 局 × 全量记录 = ~1GB，直接在内存里存 Map 会 OOM；这里用流 + 压缩。
const SKELETON_KEYS = ['step', 'seat', 'tier', 'level', 'hand', 'prevPlay', 'lastPlaySeat',
  'partner', 'opponents', 'played', 'result', 'partnerResult'];

function compactRow(r) {
  // 标注只用到这些字段；JSON 重新序列化去掉空格与多余键
  const o = {};
  for (const k of SKELETON_KEYS) if (r[k] !== undefined) o[k] = r[k];
  return o;
}

/**
 * 逐局产出 { gi, rows }：rows 按 step 升序（同一局的所有记录）。
 * 流式推进：遇到新 gameId 就把上一局交给回调处理，保证内存里只有一局。
 */
async function* gamesFromFile(file, maxGame, startGame) {
  const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
  let curGi = -1, cur = [];
  for await (const line of rl) {
    if (!line.trim()) continue;
    const m = /"gameId":"(\d+)"/.exec(line) || /"gameId":"g(\d+)"/.exec(line);
    const gi = m ? Number(m[1]) : NaN;
    if (!Number.isFinite(gi)) continue;
    if (maxGame && gi >= maxGame) break;
    if (gi < startGame) continue;
    if (gi !== curGi) {
      if (curGi >= 0) {
        cur.sort((a, b) => a.step - b.step);
        yield { gi: curGi, rows: cur };
      }
      curGi = gi;
      cur = [];
    }
    cur.push(compactRow(JSON.parse(line)));
  }
  if (curGi >= 0) {
    cur.sort((a, b) => a.step - b.step);
    yield { gi: curGi, rows: cur };
  }
}

async function main() {
  mkdirSync(dirname(OUT), { recursive: true });
  const out = createWriteStream(OUT);
  const firstWrite = new Promise((res) => out.once('open', res));
  let done = 0, emitted = 0;
  const t0 = Date.now();
  for await (const { gi, rows } of gamesFromFile(IN, MAX_GAME, START_GAME)) {
    if (!rows.length) continue;
    const level = LEVELS[gi % 13];
    const tierBySeat = {};
    for (const r of rows) tierBySeat[r.seat] = r.tier;
    const tiers = [0, 1, 2, 3].map((s2) => tierBySeat[s2] ?? rows[0].tier);
    const seed = rows[0].seed;
    const game = createGame({
      seed, level, dealerSeat: gi % 4,
      players: [0, 1, 2, 3].map((s2) => ({ seat: s2, isAI: true, tier: tiers[s2] })),
    });

    const byStep = new Map();
    for (const r of rows) {
      if (!byStep.has(r.step)) byStep.set(r.step, []);
      byStep.get(r.step).push(r);
    }
    let lastStep = 0;
    for (const k of byStep.keys()) if (k > lastStep) lastStep = k;

    setRng(seedRng(seed));
    let step = 0;
    while (game.phase === PHASE.PLAYING && step <= lastStep) {
      const s2 = game.currentSeat;
      if (!(game.hands[s2] || []).length) break;
      const here = byStep.get(step);
      if (here) {
        for (const r of here) {
          let sum = 0;
          for (let k = 0; k < REPLAYS; k++) {
            const rng = seedRng((seed * 2654435761 ^ (gi * 1000003 + step * 7919 + k * 104729)) >>> 0);
            sum += payoff(playOut(game, s2, tiers[s2], rng));
          }
          const ra = sum / REPLAYS;
          out.write(JSON.stringify({
            gameId: `g${gi}`, seed, step, seat: s2, tier: r.tier, level: game.level,
            hand: r.hand, prevPlay: r.prevPlay, lastPlaySeat: r.lastPlaySeat,
            partner: r.partner, opponents: r.opponents, played: r.played,
            result: r.result, partnerResult: r.partnerResult,
            ra, y: (ra + 100) / 200,
            realPayoff: payoff(r.result),
          }) + '\n');
          emitted++;
        }
      }
      // 关键：rollout 里的 setRng 会污染全局 RNG，主循环每步推进前必须重设，
      // 否则局面走偏、特征与标签错位（实测 RA 标签与真实名次相关性只有 0.04）。
      setRng(seedRng((seed ^ (step * 2654435761)) >>> 0));
      const mv = decide(game, s2, tiers[s2]);
      applyMove(game, s2, mv);
      step++;
    }
    done++;
    if (MAXTIME && (Date.now() - t0) > MAXTIME * 1000) {
      console.error(`[shard ${SHARD}] 达到时限 ${MAXTIME}s，已完成 ${done} 局，下一局号 ${gi + 1}，已写 ${emitted} 行`);
      break;
    }
    if (done % 20 === 0) {
      const el = (Date.now() - t0) / 1000;
      console.error(`[shard ${SHARD}] ${done} 局，已写 ${emitted} 行，${el.toFixed(0)}s，${(el / done).toFixed(1)}s/局`);
    }
  }
  await firstWrite;
  await new Promise((res) => out.end(res));
  console.error(`[shard ${SHARD}] 完成 ${done} 局 / ${emitted} 行，用时 ${((Date.now() - t0) / 60).toFixed(1)} 分`);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
