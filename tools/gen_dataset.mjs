// 自我对弈数据生成器：为「局面 → 胜率」预测器备料
// 用法: node tools/gen_dataset.mjs <局数> <输出.jsonl> [tier组合，默认 3v3]
//   例: node tools/gen_dataset.mjs 200 /tmp/test.jsonl
//       node tools/gen_dataset.mjs 20000 data/selfplay_t3.jsonl 3v3
//       node tools/gen_dataset.mjs 2000 data/selfplay_t5.jsonl 5v5
// 观测位：四家 AI 都记录（每家每次决策一行），不参与任何决策
import { appendFileSync, writeFileSync } from 'node:fs';
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide } from '../games/guandan/engines/v1/decision.js';
import { setRng } from '../games/guandan/foundation/rng.js';
import { identify } from '../games/guandan/identify.js';
import { CFG } from '../games/guandan/engines/v1/decision.js';

// 关闭 MCTS 时间预算：否则同 seed 会因机器负载跑到不同世界数，
// 数据集既不可复现，也无法校验「记录 action == 重放 decide」。
// 生成出来的数据是纯 seed 决定的，与 tools/check_dataset.mjs 的重放口径一致。
if (process.env.GEN_TIMEBUDGET !== '1') {
  for (const t of [1, 2, 3, 4, 5]) if (CFG[t]) CFG[t].mctsBudget = 1e9;
}

const GAMES = Number(process.argv[2] || 200);
const OUT = process.argv[3] || '/tmp/dataset.jsonl';
const COMBO = (process.argv[4] || '3v3').toLowerCase();
// 集群分片：--gi-start N 让本进程从局号 N 开始（gameId/seed/level/dealer 均基于真实局号），
// 各分片合并后与单机全量逐位一致（同公式）。默认 0 = 原行为。
const GI_START = (() => {
  const i = process.argv.indexOf('--gi-start');
  return i >= 0 ? Number(process.argv[i + 1]) || 0 : 0;
})();

// tier 组合：'3v3' → [3,3,3,3]；'5v5' → [5,5,5,5]；
// 也支持 '3v5' → 交错 [3,5,3,5]（同队同档）
function parseCombo(str) {
  const m = /^(\d)v(\d)$/.exec(str);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    // 同队同档：座位 0/2 用 a，1/3 用 b
    return [a, b, a, b];
  }
  const list = str.split(',').map(Number);
  if (list.length === 4 && list.every((t) => t >= 1 && t <= 5)) return list;
  return [3, 3, 3, 3];
}

const TIERS = parseCombo(COMBO);

// 固定随机源，保证同 seed 可复现（口径见 eval_core.mjs）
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

// 同步追加写：createWriteStream 的懒创建会让长任务迟迟不落盘，难以观察进度；
// 同步 append 每 2000 行一次，成本可忽略（20 秒 / 11344 行实测无差别）。
writeFileSync(OUT, '');   // 立刻创建空文件，便于外部监控
const buffer = [];
let bufferSize = 0;
const FLUSH_AT = 2000;

function writeLine(obj) {
  buffer.push(JSON.stringify(obj));
  bufferSize++;
  if (bufferSize >= FLUSH_AT) flush();
}
function flush() {
  if (!buffer.length) return;
  appendFileSync(OUT, buffer.join('\n') + '\n');
  buffer.length = 0;
  bufferSize = 0;
}

// 轻量记录策略：跟牌决策点太密，只记「领出」和「手数 ≤10」的关键决策
// 这能把每局记录数从 ~50 降到 ~15，同时保留最有信息量的局面
const COMPACT = process.env.GEN_COMPACT !== '0';
function shouldRecord(game, seat, prev) {
  if (!COMPACT) return true;
  if (!prev) return true;                       // 领出必记
  if ((game.hands[seat] || []).length <= 10) return true; // 残局必记
  return false;
}

const stats = { games: 0, rows: 0, errors: 0, errorSamples: [] };

for (let gi0 = 0; gi0 < GAMES; gi0++) {
  const gi = GI_START + gi0;   // 真实全局局号
  const seed = 700000 + gi * 13 + TIERS[0] * 1000 + TIERS[1] * 100;
  setRng(seedRng(seed));
  const level = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'][gi % 13];
  const game = createGame({
    seed,
    level,
    dealerSeat: gi % 4,
    players: [0, 1, 2, 3].map((s) => ({ seat: s, name: 'AI' + s, isAI: true, tier: TIERS[s] })),
  });

  const gameId = `g${gi}`;
  const rows = [];                 // 本局待回填 result 的记录
  const playedIds = [];            // 增量维护的已出牌 id
  const seenInHistory = { n: 0 };  // history 已消费到的位置
  let steps = 0;

  while (game.phase === PHASE.PLAYING && steps < 2000) {
    const seat = game.currentSeat;
    const hand = game.hands[seat] || [];
    if (!hand.length) break;

    const prevPlay = game.lastPlay ? game.lastPlay.info : null;
    const isLead = !game.lastPlay || game.lastPlaySeat === seat;
    const record = shouldRecord(game, seat, isLead ? null : prevPlay);

    const partner = (seat + 2) % 4;
    const opps = [(seat + 1) % 4, (seat + 3) % 4];

    // 决策前快照（手牌、上家、各方剩余），决策后落 action
    const snapshot = record ? {
      gameId,
      seed,
      step: steps,
      seat,
      tier: TIERS[seat],
      level: game.level,
      hand: hand.map((c) => c.id),
      prevPlay: prevPlay ? { type: prevPlay.type, power: prevPlay.power } : null,
      lastPlaySeat: game.lastPlaySeat,
      partner: (game.hands[partner] || []).length,
      opponents: opps.map((s) => (game.hands[s] || []).length),
      // B 线手牌预测标签（零噪声）：三家真实手牌，快照同刻产出（§25）
      opponentsHands: opps.map((s) => (game.hands[s] || []).map((c) => c.id)),
      partnerHand: (game.hands[partner] || []).map((c) => c.id),
      played: playedIds.slice(),
      result: null,
    } : null;

    const mv = decide(game, seat, TIERS[seat]);
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) {
      stats.errors++;
      if (stats.errorSamples.length < 5) {
        stats.errorSamples.push({ gameId, seat, action: mv.action, err: res.error });
      }
      break;
    }
    steps++;

    // 从 history 增量补 played（play 会往 history 推记录）
    for (let i = seenInHistory.n; i < game.history.length; i++) {
      const h = game.history[i];
      if (h.action === 'play' && h.cards) for (const c of h.cards) playedIds.push(c.id);
    }
    seenInHistory.n = game.history.length;

    if (snapshot) {
      if (mv.action === 'pass') {
        snapshot.action = { type: 'pass', cards: [] };
      } else {
        // play() 的返回值不带 info，这里自己识别一次（identify 平均 0.0077ms，可忽略）
        const info = identify(mv.cards, game.level);
        snapshot.action = {
          type: 'play',
          cards: mv.cards.map((c) => c.id),
          info: info
            ? { type: info.type, power: info.power, bombLevel: info.bombLevel ?? null, size: mv.cards.length }
            : { type: 'unknown', power: null, size: mv.cards.length },
        };
      }
      rows.push(snapshot);
    }
    if (res.finished) break;
  }

  // 局末回填：该 seat 所在队伍的最终名次
  const fr = game.finishRank || {};
  for (const r of rows) {
    // 记录该玩家自己的名次（1~4）；队友名次一并放进来便于蒸馏
    r.result = fr[r.seat] ?? null;
    r.partnerResult = fr[(r.seat + 2) % 4] ?? null;
    writeLine(r);
    stats.rows++;
  }
  stats.games++;
}

flush();
// err 单独落盘：数据集里不会有 err 行（出错即中止该局），所以必须旁路记录
const errPath = OUT.replace(/\.jsonl$/, '') + '.errors.json';
writeFileSync(errPath, JSON.stringify({
  games: stats.games, errors: stats.errors, samples: stats.errorSamples,
}, null, 2));
const errRate = stats.games ? (stats.errors / stats.games * 100) : 0;
console.log(JSON.stringify({
  out: OUT,
  tiers: TIERS,
  games: stats.games,
  rows: stats.rows,
  avgRowsPerGame: +(stats.rows / Math.max(1, stats.games)).toFixed(1),
  errorGames: stats.errors,
  errorRate: errRate.toFixed(3) + '%',
  errorSamples: stats.errorSamples,
}, null, 2));
