// 三种风格 AI 对局测试
import { createGame, play, PHASE } from './game.js';
import { decide } from './engines/v1/decision.js';

function runGame(seed, styles) {
  const players = [
    { seat: 0, name: '东', isAI: true, style: styles[0] },
    { seat: 1, name: '北', isAI: true, style: styles[1] },
    { seat: 2, name: '西', isAI: true, style: styles[2] },
    { seat: 3, name: '南', isAI: true, style: styles[3] },
  ];
  const game = createGame({ seed, level: '2', dealerSeat: 0, players });
  let steps = 0;
  while (game.phase === PHASE.PLAYING && steps < 1000) {
    const seat = game.currentSeat;
    const style = game.players[seat].style || 'balanced';
    const mv = decide(game, seat, style);
    const res = play(game, seat, mv.cards, mv.action);
    if (!res.ok) {
      console.log(`ERROR seed=${seed} seat=${seat} ${mv.action}: ${res.error}`);
      return null;
    }
    steps++;
    if (res.finished) break;
  }
  return { game, steps };
}

const stylesets = [
  ['aggressive', 'aggressive', 'conservative', 'conservative'],
  ['conservative', 'conservative', 'aggressive', 'aggressive'],
  ['balanced', 'balanced', 'balanced', 'balanced'],
];

for (let i = 0; i < stylesets.length; i++) {
  const r = runGame(1000 + i, stylesets[i]);
  if (!r) continue;
  const { game, steps } = r;
  console.log(`\n=== 风格: ${stylesets[i].join('/')} ===`);
  console.log('步数:', steps, '名次:', JSON.stringify(game.finishRank));
  console.log('结果:', JSON.stringify(game.result));
}

// 多局统计，看激进 vs 保守谁赢
let aggWins = 0, consWins = 0, total = 30;
for (let s = 0; s < total; s++) {
  const r = runGame(2000 + s, ['aggressive', 'conservative', 'aggressive', 'conservative']);
  if (!r) continue;
  const w = r.game.result?.winnerSeat;
  if (w === 0 || w === 2) aggWins++;
  else consWins++;
}
console.log(`\n激进 vs 保守 ${total} 局: 激进赢 ${aggWins}, 保守赢 ${consWins}`);
