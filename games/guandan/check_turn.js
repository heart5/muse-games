// 检查轮转和接风逻辑
import { createGame, play, PHASE } from './game.js';
import { identify, canBeat } from './identify.js';

const players = [
  { seat: 0, name: '东' }, { seat: 1, name: '北' },
  { seat: 2, name: '西' }, { seat: 3, name: '南' },
];

// 手工构造：让东出完，检查接风
const game = createGame({ seed: 999, level: '2', dealerSeat: 0, players });
// 强制东只剩一张
game.hands[0] = [game.hands[0][0]];
const single = game.hands[0][0];
console.log('东手牌:', single.rank + single.suit);

const r1 = play(game, 0, [single]);
console.log('东出牌结果:', r1, '阶段:', game.phase);
console.log('名次:', game.finishRank, '当前轮到:', game.currentSeat);

// 检查下一个人能否正常行动
const next = game.currentSeat;
console.log('下一个座位:', next, '是东的队友吗?', next === 2);
