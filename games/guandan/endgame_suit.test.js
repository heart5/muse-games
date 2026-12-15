// C1 花色串键修复回归（2026-12-16）
//
// 背景：残局求解器 handKey 旧口径只按 rank→count 计数，忽略花色。含红桃级牌
// （万能牌）或可能组成同花顺时，不同花色的手牌会共享同一 memo key，minHands
// 给出错误手数：level='7'，♥7♠7♣7♠8♥6♣4♠5 走 straight 剩 ♥7♣7 真实 cost 3，
// 但旧 key 把 ♥7♣7 与 ♠7♣7 视为同一状态（后者可拆成两张单牌 cost 2），
// 于是误报 score 2；正确应走 pair77 剩 5 张 1 手 → cost 2。
//
// 修法：实验开关 GD_ENDGAME_SUIT_KEY（默认 0）。关=旧口径逐字节等价；
// 开=handKey 用 suit+rank 排序拼接，区分花色，修复 memo 串键。
// 本测试用子进程隔离 env（solveEndgame 调用时读 env），互不污染。
import { test } from 'node:test';
import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ENDGAME = new URL('./foundation/endgame.js', import.meta.url).pathname;

// 子进程跑一次 solveEndgame，返回 { score, cards, action }，避免 env 污染。
function runWithFlag(on) {
  const code = `
    import { solveEndgame } from ${JSON.stringify(ENDGAME)};
    const card = (suit, rank, dup = 0) => ({ id: suit + rank + '_' + dup, rank, suit, isJoker: false });
    const hand = [
      card('♥','7'), card('♠','7'), card('♣','7'), card('♠','8'),
      card('♥','6'), card('♣','4'), card('♠','5'),
    ];
    const game = { hands: [hand,
      [card('♠','2'),card('♠','3'),card('♠','4'),card('♠','5'),card('♠','6')],
      [card('♣','2'),card('♣','3'),card('♣','4'),card('♣','5'),card('♣','6')],
      [card('♦','2'),card('♦','3'),card('♦','4'),card('♦','5'),card('♦','6')]],
      lastPlay: null, lastPlaySeat: -1 };
    const r = solveEndgame(game, 0, '7');
    console.log(JSON.stringify(r ? { score: r.score, cards: r.cards.map(c => c.suit + c.rank), action: r.action } : null));
  `;
  const env = { ...process.env };
  delete env.GD_ENDGAME_SUIT_KEY;
  if (on) env.GD_ENDGAME_SUIT_KEY = '1';
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: new URL('../../', import.meta.url).pathname, env, encoding: 'utf8',
  });
  return JSON.parse(out.trim());
}

test('C1 flag 关（默认）：保留旧行为——走 straight，输出逐字节不变', () => {
  assert.deepEqual(runWithFlag(false), {
    score: 2,
    cards: ['♣4', '♠5', '♥6', '♠7', '♠8'],
    action: 'play',
  });
});

test('C1 flag 开：修复串键——走 pair77，牌张正确', () => {
  const r = runWithFlag(true);
  assert.equal(r.score, 2);
  assert.equal(r.action, 'play');
  assert.deepEqual(r.cards.slice().sort(), ['♠7', '♣7'].sort());
});

test('C1 flag 开/关输出不同（证明开关确实切换了口径）', () => {
  const off = runWithFlag(false);
  const on = runWithFlag(true);
  assert.notDeepEqual(off.cards, on.cards, '两口径应给出不同出牌（straight vs pair77）');
});

test('C1 手算核对：pair77 剩 5 张 1 手；straight 剩 ♥7♣7 需 2 手', () => {
  assert.equal(runWithFlag(true).score, 2); // pair77: 1 + minHands(5 张 1 手) = 2
  assert.deepEqual(runWithFlag(false).cards, ['♣4', '♠5', '♥6', '♠7', '♠8']);
  // 旧口径虽报 score 2，但走 straight：1 + minHands(♥7♣7)=3（真实更差）
});
