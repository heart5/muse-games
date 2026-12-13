import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeTurn } from './analyze_turn.js';

// 构造牌对象（与 rules.buildDeck 的 id 格式一致：${花色}${点数}_${副本}）
const card = (suit, rank, dup = 0) =>
  ({ id: `${suit}${rank}_${dup}`, rank, suit, isJoker: false });
const big = (dup = 0) => ({ id: `joker_big_${dup}`, rank: '大', suit: '王', isJoker: true, isBig: true });
const small = (dup = 0) => ({ id: `joker_small_${dup}`, rank: '小', suit: '王', isJoker: true, isBig: false });

function baseCtx(overrides = {}) {
  return {
    seq: 1, seat: 0, action: 'play', kind: 'play',
    cards: [], cardIds: [], info: null,
    prevInfo: null, prevSeat: null, isLead: true,
    handBefore: [], handsLeft: [20, 20, 20, 20], level: '2',
    partnerSeat: 2, isHuman: true, suggestion: null, phase: 'playing',
    ...overrides,
  };
}

const codes = (r) => r.tags.map((t) => t.code);

test('单张主牌 + 领出：cardText / dims / summary 正确，无 warn', () => {
  const c = card('♠', 'A');
  const ctx = baseCtx({
    cards: [c], cardIds: [c.id],
    info: { type: 'single', power: 14, label: '单张' },
    handBefore: [c, card('♥', 'K'), small()],
  });
  const r = analyzeTurn(ctx);
  assert.equal(r.cardText, '♠A');
  assert.equal(r.dims.kind, 'play');
  assert.equal(r.dims.isLead, true);
  assert.equal(r.dims.cardCount, 1);
  assert.equal(r.dims.isBomb, false);
  assert.equal(r.dims.wildCount, 0);
  assert.equal(r.dims.stage, 'playing');
  assert.match(r.summary, /领出/);
  assert.match(r.summary, /1 张/);
  assert.equal(r.tags.filter((t) => t.severity === 'warn').length, 0);
});

test('疑似空放炸弹：出炸弹、prevInfo 空、手里还有别的牌 → 命中 E1', () => {
  const bombs = [card('♠', '8'), card('♥', '8'), card('♣', '8'), card('♦', '8')];
  const ctx = baseCtx({
    cards: bombs, cardIds: bombs.map((x) => x.id),
    info: { type: 'bomb', power: 8, bombLevel: 3, size: 4, label: '4张炸弹' },
    handBefore: [...bombs, card('♠', '3'), big()],
    isLead: true, prevInfo: null, prevSeat: null,
  });
  const r = analyzeTurn(ctx);
  assert.ok(codes(r).includes('E1_EMPTY_BOMB'), `tags=${codes(r)}`);
  assert.equal(r.tags.find((t) => t.code === 'E1_EMPTY_BOMB').severity, 'warn');
  assert.match(r.tags.find((t) => t.code === 'E1_EMPTY_BOMB').label, /疑似/);
});

test('走人炸弹（cards.length === handBefore.length）→ 不命中 E1', () => {
  const bombs = [card('♠', '8'), card('♥', '8'), card('♣', '8'), card('♦', '8')];
  const ctx = baseCtx({
    cards: bombs, cardIds: bombs.map((x) => x.id),
    info: { type: 'bomb', power: 8, bombLevel: 3, size: 4, label: '4张炸弹' },
    handBefore: bombs,
  });
  const r = analyzeTurn(ctx);
  assert.ok(!codes(r).includes('E1_EMPTY_BOMB'), `tags=${codes(r)}`);
});

test('残局不顶牌：pass、手牌少、上家对手、手里有能压的牌 → 命中 E2', () => {
  // 上家对手（seat=0, prevSeat=1）出单张 3；手里有 A 可压。
  const ctx = baseCtx({
    action: 'pass', kind: 'pass', cards: [], cardIds: [],
    info: null,
    prevInfo: { type: 'single', power: 3, label: '单张' }, prevSeat: 1,
    isLead: false,
    handBefore: [card('♠', 'A'), card('♥', 'K'), card('♣', '5')],
    // 权威口径：对手临门（座位 +1/+3 最小剩牌 ≤3），不是自己牌少。
    handsLeft: [8, 2, 6, 9],
  });
  const r = analyzeTurn(ctx);
  assert.ok(codes(r).includes('E2_ENDGAME_NO_BLOCK'), `tags=${codes(r)}`);
  assert.equal(r.cardText, '过');
  assert.match(r.summary, /pass/);
});

test('铺张：真人出 5 张、建议 3 张 → 命中 E5_OVERPLAY（与 E4 反向分开）', () => {
  const five = [card('♠', '4'), card('♥', '5'), card('♣', '6'), card('♦', '7'), card('♠', '8')];
  const three = [card('♣', '9'), card('♦', '9'), card('♠', '9')];
  const ctx = baseCtx({
    cards: five, cardIds: five.map((x) => x.id),
    info: { type: 'straight', power: 8, label: '顺子' },
    handBefore: [...five, ...three],
    isHuman: true,
    suggestion: { action: 'play', cardIds: three.map((x) => x.id), source: 'test' },
  });
  const r = analyzeTurn(ctx);
  assert.ok(codes(r).includes('E5_OVERPLAY'), `tags=${codes(r)}`);
});

test('红桃级牌 wildCount 正确', () => {
  const level = '2';
  const wild1 = card('♥', '2', 0);
  const wild2 = card('♥', '2', 1);
  const normal = card('♠', '2');
  const ctx = baseCtx({
    cards: [wild1, normal, wild2], cardIds: [wild1.id, normal.id, wild2.id],
    level, handBefore: [wild1, normal, wild2, card('♥', '3')],
  });
  const r = analyzeTurn(ctx);
  // 契约口径：wildCount = cards 中红桃级牌数量（本例 3 张里有 2 张 ♥2）
  assert.equal(r.dims.wildCount, 2);

  // 手牌中没有红桃级牌时为 0
  const r2 = analyzeTurn(baseCtx({ cards: [normal], level, handBefore: [normal] }));
  assert.equal(r2.dims.wildCount, 0);
});

test('PASS_LEAD：领出却 pass → 标 info 标签', () => {
  const r = analyzeTurn(baseCtx({
    action: 'pass', kind: 'pass', cards: [], cardIds: [], info: null,
    isLead: true, prevInfo: null, prevSeat: null,
  }));
  const t = r.tags.find((x) => x.code === 'PASS_LEAD');
  assert.ok(t, `tags=${r.tags.map((x) => x.code)}`);
  assert.equal(t.severity, 'info');
  assert.equal(r.cardText, '过');
});

test('E3 疑似拆结构：出单张 A，手里同点数还剩 2 张 → 命中 E3', () => {
  const a0 = card('♠', 'A', 0);
  const ctx = baseCtx({
    cards: [a0], cardIds: [a0.id],
    info: { type: 'single', power: 14, label: '单张' },
    handBefore: [a0, card('♥', 'A'), card('♣', 'A'), card('♦', '3')],
  });
  const r = analyzeTurn(ctx);
  const t = r.tags.find((x) => x.code === 'E3_SPLIT_STRUCTURE');
  assert.ok(t, `tags=${r.tags.map((x) => x.code)}`);
  assert.equal(t.severity, 'info');
});

test('GOOD_BOMB_TIMING：炸弹压对手且对手临门（≤3）→ 命中 good，且与 E1 互斥', () => {
  const bombs = [card('♠', '8'), card('♥', '8'), card('♣', '8'), card('♦', '8')];
  const ctx = baseCtx({
    cards: bombs, cardIds: bombs.map((x) => x.id),
    info: { type: 'bomb', power: 8, bombLevel: 3, size: 4, label: '4张炸弹' },
    handBefore: bombs,   // 全手炸弹走人，不触发 E1
    prevInfo: { type: 'single', power: 3, label: '单张' }, prevSeat: 1,
    isLead: false, handsLeft: [4, 2, 10, 10],
  });
  const r = analyzeTurn(ctx);
  const t = r.tags.find((x) => x.code === 'GOOD_BOMB_TIMING');
  assert.ok(t, `tags=${r.tags.map((x) => x.code)}`);
  assert.equal(t.severity, 'good');
});

test('口径收紧：只有炸弹能压时出炸弹不报 E1（避免误伤合法炸弹）', () => {
  // 手里除炸弹外只有一张小单张，且 prev 是更大的单张 → 非炸弹牌压不住。
  const bombs = [card('♠', '8'), card('♥', '8'), card('♣', '8'), card('♦', '8')];
  const small = card('♦', '3');
  const ctx = baseCtx({
    cards: bombs, cardIds: bombs.map((x) => x.id),
    info: { type: 'bomb', power: 8, bombLevel: 3, size: 4, label: '4张炸弹' },
    handBefore: [...bombs, small],
    prevInfo: { type: 'single', power: 14, label: '单张' }, prevSeat: 1, isLead: false,
  });
  assert.ok(!codes(analyzeTurn(ctx)).includes('E1_EMPTY_BOMB'));
});

test('口径收紧：对手未临门时 pass 不报 E2（自家牌少不算残局）', () => {
  const ctx = baseCtx({
    action: 'pass', kind: 'pass', info: null, isLead: false,
    prevInfo: { type: 'single', power: 3, label: '单张' }, prevSeat: 1,
    handBefore: [card('♠', 'A'), card('♥', 'K'), card('♣', '5')],
    handsLeft: [20, 12, 20, 20],   // 对手还远
  });
  assert.ok(!codes(analyzeTurn(ctx)).includes('E2_ENDGAME_NO_BLOCK'));
});

test('E4 反向：建议非炸弹、对手临门时真人 pass → 命中 warn', () => {
  const sug = card('♠', 'A');
  const ctx = baseCtx({
    action: 'pass', kind: 'pass', info: null, isLead: false,
    prevInfo: { type: 'single', power: 3, label: '单张' }, prevSeat: 1,
    handBefore: [sug, card('♥', 'K')],
    handsLeft: [8, 2, 6, 9],
    isHuman: true, suggestion: { action: 'play', cardIds: [sug.id] },
  });
  const t = analyzeTurn(ctx).tags.find((x) => x.code === 'E4_WORSE_THAN_SUGGESTION');
  assert.ok(t, '应命中 E4 反向');
  assert.equal(t.severity, 'warn');
});

test('口径修正：领出大王（强单张）即使对手临门也不报 E2_LEAD_WEAK', () => {
  // 线上 seq96：真人领出大王，原判据误判「送单张」。
  const ctx = baseCtx({
    cards: [big()], cardIds: ['joker_big_0'],
    info: { type: 'single', power: 1000, label: '单张' },
    handBefore: [big(), card('♠', 'K'), card('♥', '3')],
    isLead: true, handsLeft: [8, 2, 6, 9],
  });
  assert.ok(!codes(analyzeTurn(ctx)).includes('E2_LEAD_WEAK'), `tags=${codes(analyzeTurn(ctx))}`);
});

test('口径修正：同花顺炸弹别名（straight_flush）空放命中 E1（与权威正则对齐）', () => {
  const flush = [card('♠', '9'), card('♠', '10'), card('♠', 'J'), card('♠', 'Q'), card('♠', 'K')];
  const ctx = baseCtx({
    cards: flush, cardIds: flush.map((x) => x.id),
    info: { type: 'straight_flush', power: 13, bombLevel: 5, size: 5, label: '同花顺' },
    handBefore: [...flush, card('♣', '3')],
    isLead: true, prevInfo: null, prevSeat: null,
  });
  assert.ok(codes(analyzeTurn(ctx)).includes('E1_EMPTY_BOMB'), `tags=${codes(analyzeTurn(ctx))}`);
});

test('口径修正：上家是队友时真人 pass 不报 E4（不压队友是正确配合）', () => {
  // 线上 seq90：真人手中只剩大王+♥A，上家是队友出单张，pass 不压却曾被 E4 误判。
  const bigCard = big();
  const ctx = baseCtx({
    action: 'pass', kind: 'pass', info: null, isLead: false,
    prevInfo: { type: 'single', power: 13, label: '单张' }, prevSeat: 2, // seat=0 → partner=2
    handBefore: [bigCard, card('♥', 'A')],
    handsLeft: [2, 7, 0, 8],
    isHuman: true, suggestion: { action: 'play', cardIds: [bigCard.id] },
  });
  assert.ok(!codes(analyzeTurn(ctx)).includes('E4_WORSE_THAN_SUGGESTION'),
    `tags=${codes(analyzeTurn(ctx))}`);
});

test('纯函数：不修改传入 ctx、cards、handBefore', () => {
  const c = card('♠', 'A');
  const cards = [c];
  const handBefore = [c, big()];
  const ctx = baseCtx({ cards, handBefore, cardIds: [c.id] });
  const snapshot = JSON.stringify(ctx);
  analyzeTurn(ctx);
  assert.equal(JSON.stringify(ctx), snapshot);
});
