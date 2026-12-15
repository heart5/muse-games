// L0 牌型识别/贡还硬错修复回归（2026-12-15，主控审查 B5/B6 + B1 依赖复核）
// 每条先失败复现，再修；与 identify.test.js 的 B1–B4 分开，便于独立回滚。
import { test } from 'node:test';
import assert from 'node:assert';
import { createGame, play, submitTribute, PHASE } from './game.js';
import { validateTribute, rankLabel } from './tribute.js';
import { inferLevel } from './actions.js';
import { LEVEL_CARD_VALUE } from './evaluation.js';

const card = (suit, rank, dup = 0) =>
  ({ id: `${suit}${rank}_${dup}`, rank, suit, isJoker: false });

// 王牌对象：小王 rank='小'/isBig=false，大王 rank='大'/isBig=true（buildDeck 同口径）。
const joker = (isBig, dup = 0) => ({
  id: `joker_${isBig ? 'big' : 'small'}_${dup}`,
  rank: isBig ? '大' : '小', suit: '王', isJoker: true, isBig,
});

// ─────────────────────────────────────────────────────────
// B5：还贡必须小于所收贡牌
// ─────────────────────────────────────────────────────────

function tributeGame({ level = '2', givenRank = '10', givenCard = null } = {}) {
  // 手工构造一个处于 return 阶段的最小对局：t.to=1 需要还贡给 0。
  // givenCard 可显式传入王牌等任意牌对象；不传则按 givenRank 造普通牌（保持既有测试不变）。
  const g = createGame({ seed: 1, level, players: [
    { seat: 0 }, { seat: 1 }, { seat: 2 }, { seat: 3 },
  ] });
  g.phase = PHASE.TRIBUTE;
  const given = givenCard || card('♠', givenRank, 0);
  g.tributeTask = {
    pairs: [[1, 0]], index: 0, kind: 'return',
    from: 1, to: 0, given,
  };
  g.hands[1] = [card('♠', '10'), card('♣', '3')];
  return { g, given };
}

test('B5 validateTribute：还出与贡牌同点的 10 应被拒绝', () => {
  const { g, given } = tributeGame({ level: '2', givenRank: '10' });
  const sameRank = card('♥', '10', 1); // 与贡牌同点 10
  const check = validateTribute(g, 1, sameRank, 'return', g.hands[1], given);
  assert.equal(check.ok, false, '还贡牌必须严格小于所收贡牌');
});

test('B5 validateTribute：还出大于贡牌的牌应被拒绝', () => {
  const { g } = tributeGame({ level: '2', givenRank: '5' });
  const bigger = card('♥', '9', 1);
  const check = validateTribute(g, 1, bigger, 'return', g.hands[1], card('♠', '5'));
  assert.equal(check.ok, false);
});

test('B5 validateTribute：严格小于贡牌的牌应被接受', () => {
  const { g, given } = tributeGame({ level: '2', givenRank: '10' });
  const smaller = card('♣', '3');
  const check = validateTribute(g, 1, smaller, 'return', g.hands[1], given);
  assert.equal(check.ok, true);
});

test('B5 submitTribute：整条链路拒绝同点还贡，牌与任务状态不变', () => {
  const { g, given } = tributeGame({ level: '2', givenRank: '10' });
  const sameRank = card('♥', '10', 1);
  g.hands[1].push(sameRank); // 客户端试图还这张同点 10
  const before = g.hands[1].slice();
  const res = submitTribute(g, 1, sameRank.id);
  assert.equal(res.ok, false);
  assert.deepEqual(g.hands[1].map((c) => c.id), before.map((c) => c.id));
  assert.equal(g.tributeTask.kind, 'return');
  assert.equal(g.tributeTask.given.id, given.id);
});

test('B5 无 given 时（兼容旧调用）不做大小校验，保持向后兼容', () => {
  const { g } = tributeGame({ level: '2', givenRank: '10' });
  const ten = card('♥', '10', 1);
  // 不传 given：仍按旧的 ≤10/非王/非级牌 规则接受
  const check = validateTribute(g, 1, ten, 'return', g.hands[1]);
  assert.equal(check.ok, true);
});

// ─────────────────────────────────────────────────────────
// B5 回归（2026-12-16）：王作贡牌时还贡死锁 + 错误文案可读性
// 根因：旧用 naturalValue（王→0）比大小，NV(card)>=0 恒真 → 还贡永远被拒。
// 正解：统一 cardValue 量纲（王 900/1000），普通还贡牌均更小，约束自然成立。
// ─────────────────────────────────────────────────────────

for (const { label, givenCard, expectLabel } of [
  { label: '小王', givenCard: joker(false), expectLabel: '小王' },
  { label: '大王', givenCard: joker(true), expectLabel: '大王' },
]) {
  test(`B5 王作贡牌（${label}）：普通还贡牌不再被「小于贡牌」规则拒绝`, () => {
    const { g, given } = tributeGame({ level: '2', givenCard });
    // 3 / 10 / A 三档普通牌：cardValue ≤14，远小于王的 900/1000，
    // 绝不应再触发「还贡的牌必须小于所收贡牌」这条死锁错误。
    // 注意 A(14)>10 仍可能被另一条独立的「≤10」规则拒绝（合法约束），
    // 故此处断言的是「错误不是小于贡牌规则」，而非整体一定通过。
    for (const rank of ['3', '10', 'A']) {
      const ret = card('♣', rank, 1);
      const check = validateTribute(g, 1, ret, 'return', [...g.hands[1], ret], given);
      assert.ok(
        !/小于所收贡牌/.test(check.error || ''),
        `贡 ${label} 时还 ${rank} 不应被「小于贡牌」规则拒绝（实际：${check.error}）`,
      );
    }
    // 3 / 10 在 ≤10 范围内，应整体通过；A 单独验证不应死锁即可。
    for (const rank of ['3', '10']) {
      const ret = card('♣', rank, 1);
      assert.equal(
        validateTribute(g, 1, ret, 'return', [...g.hands[1], ret], given).ok,
        true,
        `贡 ${label} 时还 ${rank} 应被接受`,
      );
    }
  });

  test(`B5 王作贡牌（${label}）：错误文案映射为「${expectLabel}」而非裸单字`, () => {
    // 修复后王作贡牌时任何合法普通还贡牌都通过（见上一条），比较拒绝分支不再可达；
    // 文案可读性由 rankLabel 保证，直接断言映射口径：大→大王、小→小王、其它→原 rank。
    assert.equal(rankLabel(givenCard.rank), expectLabel);
    assert.ok(!/^小$|^大$/.test(rankLabel(givenCard.rank)), '不应输出裸单字');
    assert.equal(rankLabel('10'), '10', '普通牌保持原 rank');
  });
}

// ─────────────────────────────────────────────────────────
// B6：play() 必须用手中真实牌对象识别，不能信客户端伪造牌面
// ─────────────────────────────────────────────────────────

function playGame() {
  const g = createGame({ seed: 7, level: '2', players: [
    { seat: 0 }, { seat: 1 }, { seat: 2 }, { seat: 3 },
  ] });
  g.phase = PHASE.PLAYING;
  return g;
}

test('B6 play()：客户端伪造牌面被忽略，按手中真实牌识别与记史', () => {
  const g = playGame();
  const real = g.hands[0][0]; // 手中一张真实牌
  // 伪造牌面：id 是真的（能通过 id 校验），rank/suit/额外字段是假的。
  const forged = { ...real, rank: 'K', suit: '♠', injected: 'dirty' };
  const res = play(g, 0, [forged]);
  assert.equal(res.ok, true, 'id 合法即允许出牌，但牌面必须取真实值');
  // 关键：lastPlay/history 里存的必须是真实牌对象，不能是客户端伪造对象。
  assert.equal(g.lastPlay.cards[0].rank, real.rank, '识别/记史用真实 rank');
  assert.equal(g.lastPlay.cards[0].suit, real.suit, '识别/记史用真实 suit');
  assert.equal(g.lastPlay.cards[0].id, real.id);
  assert.ok(!('injected' in g.lastPlay.cards[0]), 'lastPlay 不应含客户端注入字段');
  const played = g.history.find((h) => h.action === 'play');
  assert.equal(played.cards[0].rank, real.rank, 'history 用真实 rank');
  assert.ok(!('injected' in played.cards[0]), 'history 不应含客户端注入字段');
});

test('B6 play()：伪造牌面不能改变牌型判定（低牌伪造成高牌骗过 canBeat）', () => {
  const g = playGame();
  // 0 号出一张真实小单张；轮到 1 号时，1 号拿自己手里另一张牌伪造 id/rank 想压过。
  const first = g.hands[0][0];
  assert.equal(play(g, 0, [first]).ok, true);
  // currentSeat 变成 1；1 号用手里一张真实牌，但把 rank 伪造成 A。
  const seat1 = 1;
  assert.equal(g.currentSeat, seat1);
  const real1 = g.hands[seat1][0];
  const forged1 = { ...real1, rank: 'A', suit: '♠' };
  // 不管伪造后能否压过，服务端的 info 必须按真实牌算：
  const res = play(g, seat1, [forged1]);
  if (res.ok) {
    assert.equal(g.lastPlay.cards[0].rank, real1.rank);
  } else {
    // 若真实牌确实压不过（合法拒绝），lastPlay 仍是 0 号的牌。
    assert.equal(g.lastPlay.cards[0].id, first.id);
  }
});

// ─────────────────────────────────────────────────────────
// B1 依赖复核：actions.inferLevel 读单张 cardValue，不受炸弹 power 改动影响
// ─────────────────────────────────────────────────────────

test('B1 inferLevel 仍靠单张 power=800 反推级牌，与炸弹 power 无关', () => {
  const acts = [
    { action: 'play', seat: 1, payload: JSON.stringify({
      cards: ['♥9_0'], info: { power: LEVEL_CARD_VALUE, type: 'single' },
    }) },
  ];
  assert.equal(inferLevel(acts), '9');
});
