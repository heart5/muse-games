import { createGame, play, PHASE } from './game.js';
import { identify } from './identify.js';

// 简化 AI：随机挑一手能出的牌
function pickMove(game, seat) {
  const hand = game.hands[seat];
  if (hand.length === 0) return { action: 'pass' };
  const prev = game.lastPlay ? game.lastPlay.info : null;
  // 尝试所有单张
  for (const c of hand) {
    const info = identify([c], game.level);
    if (!change(prev) && (!prev || canBeatSafe(info, prev))) return { action: 'play', cards: [c] };
  }
  function change(x) { return false; }
  if (!prev) return { action: 'play', cards: [hand[0]] };
  return { action: 'pass' };
}

import { canBeat } from './identify.js';
function canBeatSafe(a, b) { return canBeat(a, b); }

const players = [
  { seat: 0, name: '东' }, { seat: 1, name: '北' },
  { seat: 2, name: '西' }, { seat: 3, name: '南' },
];
const game = createGame({ seed: 12345, level: '2', dealerSeat: 0, players });
console.log('初始手牌数:', game.hands.map((h) => h.length));
console.log('阶段:', game.phase, '当前座位:', game.currentSeat);

let steps = 0;
while (game.phase === PHASE.PLAYING && steps < 500) {
  const seat = game.currentSeat;
  const mv = pickMove(game, seat);
  const res = play(game, seat, mv.cards, mv.action);
  if (!res.ok) {
    console.log('失败:', res.error, 'seat', seat, 'action', mv.action);
    break;
  }
  steps++;
  if (res.finished) break;
}
console.log('步骤:', steps, '阶段:', game.phase);
console.log('名次:', game.finishRank);
console.log('结果:', game.result);
