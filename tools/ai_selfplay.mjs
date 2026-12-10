// AI 对 AI 批量对局：在服务端直接跑指定档位组合的完整对局并落库
//
// 用途：攒「每档打赢多少」的样本，用于评估档位强弱。
//       不需要浏览器/WebSocket，纯服务端驱动。
//
// 用法:
//   node tools/ai_selfplay.mjs --games 40 --tiers 1,3,1,3 --level 2 [--db data/muse.db] [--dry]
//   node tools/ai_selfplay.mjs --roundrobin --games 30      # 跑 1v2 1v3 ... 4v5 全部配对的镜像局
//
// 落库：写 matches / match_players / match_actions，room_id 统一为 'ai_selfplay'，
//       这样 tier_report 能按 ai_tier 统计，且不会和真人房间混在一起。

import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/engines/v1/decision.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : dflt;
};
const flag = (name) => args.includes('--' + name);

const GAMES = Number(opt('games', 20));
const LEVEL = String(opt('level', '2'));
const DB = opt('db', null);
const DRY = flag('dry');
const ROUNDROBIN = flag('roundrobin');
const SEED_BASE = Number(opt('seed', 700000));
const SAVE = flag('save');

// 档位组合：把「A 档 vs B 档」拆成两桌镜像（避免座位偏好）
function pairings() {
  if (!ROUNDROBIN) {
    // --tiers 只给两个档位，例如 1,3 → 座位 [1,3,1,3]（队内同档，两队不同档）
    const t = opt('tiers', '1,3').split(',').map(Number);
    const lo = t[0], hi = t[1];
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || lo === hi) {
      throw new Error('--tiers 需要两个不同档位，例如 1,3');
    }
    const a = Math.min(lo, hi), b = Math.max(lo, hi);
    return [
      { low: a, high: b, seats: [a, b, a, b] },
      { low: a, high: b, seats: [b, a, b, a] },   // 镜像：消除座位偏好
    ];
  }
  const out = [];
  for (let a = 1; a <= 5; a++) {
    for (let b = a + 1; b <= 5; b++) {
      out.push({ low: a, high: b, seats: [a, b, a, b] });
      out.push({ low: a, high: b, seats: [b, a, b, a] });   // 镜像
    }
  }
  return out;
}

function runOne(seed, tiers) {
  const players = [0, 1, 2, 3].map((s) => ({
    seat: s, name: `AI${tiers[s]}-${s}`, isAI: true, aiTier: tiers[s],
  }));
  const g = createGame({ seed, level: LEVEL, dealerSeat: 0, players });
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < 2000) {
    const seat = g.currentSeat;
    const mv = decide(g, seat, tiers[seat]);
    const r = play(g, seat, mv.cards, mv.action);
    if (!r.ok) return { err: `seat${seat} ${r.error}` };
    steps++;
    if (r.finished) break;
  }
  if (g.phase === PHASE.TRIBUTE) return { err: 'tribute-incomplete' };
  return { g, steps };
}

async function main() {
  const table = new Map(); // "a vs b" -> {a,b,aWin,bWin,err}
  let recordMatch = null;
  if (SAVE) {
    const ws = await import('../platform/ws.js');
    recordMatch = ws.recordMatch;
  }

  const list = pairings();
  let total = 0, ok = 0, err = 0;
  const t0 = Date.now();

  for (const p of list) {
    for (let i = 0; i < GAMES; i++) {
      const seed = SEED_BASE + total * 97 + i;
      const r = runOne(seed, p.seats);
      total++;
      if (r.err) { err++; continue; }
      ok++;

      const w = r.g.result?.winnerSeat;
      const key = `${p.low}v${p.high}`;
      if (!table.has(key)) table.set(key, { low: p.low, high: p.high, n: 0, lowWin: 0, highWin: 0 });
      const row = table.get(key);
      row.n++;
      // 判断哪一方赢：座位 0/2 是 p.seats[0]，1/3 是 p.seats[1]
      const winnerTier = p.seats[w % 4];
      if (winnerTier === p.low) row.lowWin++; else row.highWin++;

      // 落库：只有显式 --save 才写，且 room_id 标记为 ai_selfplay，
      // 便于在报告里与真人房间区分（默认不写，避免污染线上统计）
      if (SAVE && recordMatch) {
        try {
          recordMatch({
            id: 'ai_selfplay',
            roundNo: 0,
            game: r.g,
            seats: players0(p.seats),
          });
        } catch (e) { /* 单局落库失败不中断批量跑 */ }
      }
    }
  }

  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`跑完 ${total} 局（成功 ${ok}，失败 ${err}），耗时 ${dt}s`);
  console.log('');
  const wilson = (k, n) => {
    if (!n) return [0, 1];
    const z = 1.96, p = k / n, d = 1 + (z * z) / n;
    const c = p + (z * z) / (2 * n);
    const s2 = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
    return [Math.max(0, (c - s2) / d), Math.min(1, (c + s2) / d)];
  };
  console.log('配对      局数  低档胜率  95%CI              高档胜率  判定');
  for (const [key, r] of [...table.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const [lo, hi] = wilson(r.lowWin, r.n);
    // 区间跨过 50% 视为「分不出差异」
    const verdict = lo > 0.5 ? '低档更强' : hi < 0.5 ? '高档更强' : '分不出';
    console.log(
      `${key.padEnd(9)} ${String(r.n).padStart(4)}  ` +
      `${(100 * r.lowWin / r.n).toFixed(1).padStart(7)}%  ` +
      `[${(100 * lo).toFixed(0)}%~${(100 * hi).toFixed(0)}%]`.padEnd(18) +
      `${(100 * r.highWin / r.n).toFixed(1).padStart(7)}%  ${verdict}`
    );
  }
  const weak = [...table.values()].filter((r) => {
    const [lo, hi] = wilson(r.lowWin, r.n);
    return !(lo > 0.5 || hi < 0.5);
  });
  if (weak.length) {
    console.log('');
    console.log(`提示：${weak.map((r) => `${r.low}v${r.high}`).join('、')} 的置信区间跨过 50%，样本不足以判定强弱；加 --games 再跑。`);
  }
}

function players0(tiers) {
  return tiers.map((t, s) => ({ seat: s, userId: null, isAI: true, aiTier: t, name: `AI${t}-${s}`, style: 'balanced' }));
}

main().catch((e) => { console.error(e); process.exit(1); });
