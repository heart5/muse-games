#!/usr/bin/env node
// 统计「同队压牌」：同一手牌里，后者与当前最大牌持有者同队却仍然压牌。
// 用于量化「队友互相抢牌」的严重度，改队友规则前后对比。
// 用法：node tools/partner_collision.mjs --games 60 [--engine v1] [--tier 3]

import { createGame, play, PHASE } from '../games/guandan/game.js';
import { identify } from '../games/guandan/identify.js';
import { decideWith } from '../games/guandan/engines/index.js';

const BOMB = new Set(['bomb', 'four_kings', 'straight_flush']);

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

const GAMES = Number(arg('games', 60));
const ENGINE = arg('engine', 'v1');
const TIER = Number(arg('tier', 3));
const team = (s) => s % 2;

let totalCollide = 0;
let bombOnPartner = 0;
let totalPlays = 0;
const samples = [];

function playOne(seed) {
  const players = [0, 1, 2, 3].map((s) => ({ seat: s, userId: null, name: `P${s}`, isAI: true, tier: TIER }));
  const g = createGame({ seed, level: '2', dealerSeat: 0, players });

  // 跳过贡还阶段
  let guard = 0;
  while (g.phase === PHASE.TRIBUTE && guard++ < 20) {
    const t = g.tributeTask;
    if (!t) break;
    const hand = g.hands[t.from] || [];
    if (!hand.length) break;
    const r = play(g, t.from, [hand[hand.length - 1]], 'play');
    if (!r.ok) break;
  }

  let leadSeat = null; // 当前最大牌持有者
  let passCnt = 0;
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps++ < 400) {
    const seat = g.currentSeat;
    const mv = decideWith(ENGINE, g, seat, TIER);
    const cards = mv.cards || [];

    if (mv.action === 'play' && cards.length) {
      totalPlays++;
      if (leadSeat !== null && seat !== leadSeat && team(seat) === team(leadSeat)) {
        totalCollide++;
        const info = identify(cards, g.level) || {};
        if (BOMB.has(info.type)) {
          bombOnPartner++;
          if (samples.length < 5) samples.push({ seed, seat, leadSeat, type: info.type });
        }
      }
      leadSeat = seat;
      passCnt = 0;
      const res = play(g, seat, cards, 'play');
      if (!res.ok) break;
    } else {
      passCnt++;
      if (passCnt >= 3) {
        leadSeat = null;
        passCnt = 0;
      }
      const res = play(g, seat, [], 'pass');
      if (!res.ok) break;
    }
  }
}

for (let i = 0; i < GAMES; i++) playOne(1000 + i * 7);

console.log(`引擎 ${ENGINE} tier${TIER} 共 ${GAMES} 局`);
console.log(`出牌总数: ${totalPlays}`);
console.log(`同队压牌: ${totalCollide} 次  (每局 ${(totalCollide / GAMES).toFixed(2)})`);
console.log(`其中炸弹压队友: ${bombOnPartner} 次`);
if (samples.length) console.log('样例:', JSON.stringify(samples));
