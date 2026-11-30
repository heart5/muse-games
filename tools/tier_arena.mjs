// 分档对打台：验证 tiers 阶梯与区分度（不改生产库、纯内存）
// 用法: node tools/tier_arena.mjs [每对局数] [档位列表: 1,2,3,4,5]
import { createGame, play, PHASE } from '../games/guandan/game.js';
import { decide, setRng, CFG } from '../games/guandan/ai.js';

// 测试台关闭时间预算：Date.now() 兜底会让同 seed 因机器负载跑出不同世界数，
// 结果不可复现。测区分度只认 worlds，性能测试另有脚本。
for (const t of [1, 2, 3, 4, 5]) {
  if (CFG[t]) CFG[t].mctsBudget = 1e9;
}

// 固定随机源：每局用 seed 派生，保证同 seed 同结果（1 档 noise 0.6 不固定无法比较）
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

const N = Number(process.argv[2] || 24);
const TIERS = (process.argv[3] || '3,4,5').split(',').map(Number);

function runGame(seed, tiers) {
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, name: 'P' + s, isAI: true, tier: tiers[s] }));
  setRng(seedRng(seed));
  const game = createGame({ seed, level: '2', dealerSeat: 0, players });
  let steps = 0;
  while (game.phase === PHASE.PLAYING && steps < 2000) {
    // 进贡阶段：按 game 自带逻辑推进
    if (game.phase === PHASE.TRIBUTE) break;
    const seat = game.currentSeat;
    const mv = decide(game, seat, game.players[seat].tier ?? tiers[seat]);
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) return { err: `seat=${seat} ${mv.action} ${res.error}` };
    steps++;
    if (res.finished) break;
  }
  return { game, steps };
}

// 队伍 0/2（A 队）对 1/3（B 队）：A 侧两座都用 a，B 侧用 b
function duel(a, b, n) {
  let aWin = 0, bWin = 0, errs = 0;
  for (let i = 0; i < n; i++) {
    const swap = i % 2 === 1;           // 换边，抵消发牌/座位偏差
    const tiers = swap ? [b, a, b, a] : [a, b, a, b];
    const r = runGame(9000 + i * 7 + a * 100 + b, tiers);
    if (!r.game || r.err) { errs++; continue; }
    const w = r.game.result?.winnerSeat;
    // a 档所在座位：不换边时是 0/2，换边后是 1/3。
    // 原写法 (w===0||w===2) ? !swap : swap 在 swap=true 时判断反了，
    // 正反手互相抵消，导致任何配对都稳定落在 ~50%。
    const aSeatsAreEven = !swap;
    const winnerIsEven = (w === 0 || w === 2);
    const aWon = winnerIsEven === aSeatsAreEven;
    if (aWon) aWin++; else bWin++;
  }
  return { aWin, bWin, errs, rate: aWin + bWin ? aWin / (aWin + bWin) : 0 };
}

const pairs = [];
for (let i = 0; i < TIERS.length; i++) {
  for (let j = i + 1; j < TIERS.length; j++) pairs.push([TIERS[i], TIERS[j]]);
}

console.log(`每对 ${N} 局（正反手各半）`);
console.log('对局            低档胜率   结果');
for (const [lo, hi] of pairs) {
  const r = duel(lo, hi, N);
  console.log(`tier${lo} vs tier${hi}   ${(r.rate * 100).toFixed(1).padStart(5)}%   ${r.aWin}:${r.bWin}  err=${r.errs}`);
}
