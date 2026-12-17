import { test } from 'node:test';
import assert from 'node:assert';
import { identify, canBeat } from './identify.js';
import { buildDeck, RANKS, SUITS } from './rules.js';
import { LEVEL_CARD_VALUE } from './evaluation.js';

function card(suit, rank, dup = 0) {
  if (rank === '大') return { id: `joker_big_${dup}`, rank: '大', suit: '王', isJoker: true, isBig: true };
  if (rank === '小') return { id: `joker_small_${dup}`, rank: '小', suit: '王', isJoker: true, isBig: false };
  return { id: `${suit}${rank}_${dup}`, rank, suit, isJoker: false };
}

test('单张', () => {
  const r = identify([card('♠', 'A')], '2');
  assert.equal(r.type, 'single');
});

test('对子', () => {
  const r = identify([card('♠', 'K'), card('♥', 'K')], '2');
  assert.equal(r.type, 'pair');
});

test('级牌对子大于 A 对子', () => {
  const pairA = identify([card('♠', 'A'), card('♥', 'A')], '2');
  const pairLevel = identify([card('♠', '2'), card('♣', '2')], '2');
  assert.ok(canBeat(pairLevel, pairA));
});

test('三同张', () => {
  const r = identify([card('♠', '8'), card('♥', '8'), card('♣', '8')], '2');
  assert.equal(r.type, 'triple');
});

test('顺子 5 张', () => {
  const r = identify([
    card('♠', '4'), card('♥', '5'), card('♣', '6'), card('♦', '7'), card('♠', '8'),
  ], '2');
  assert.equal(r.type, 'straight');
});

test('顺子 23456（2 可参与）', () => {
  const r = identify([
    card('♠', '2'), card('♥', '3'), card('♣', '4'), card('♦', '5'), card('♠', '6'),
  ], '7');
  assert.equal(r?.type, 'straight');
});

test('顺子 A2345（A 当 1）', () => {
  const r = identify([
    card('♠', 'A'), card('♥', '2'), card('♣', '3'), card('♦', '4'), card('♠', '5'),
  ], '7');
  assert.equal(r?.type, 'straight');
  assert.equal(r.power, 5);   // 以 5 为大小
});

test('顺子 JQKA2 不成立（A 与 2 不相连）', () => {
  const r = identify([
    card('♠', 'J'), card('♥', 'Q'), card('♣', 'K'), card('♦', 'A'), card('♠', '2'),
  ], '7');
  assert.notEqual(r?.type, 'straight');
});

test('顺子 QKA23 不成立', () => {
  const r = identify([
    card('♠', 'Q'), card('♥', 'K'), card('♣', 'A'), card('♦', '2'), card('♠', '3'),
  ], '7');
  assert.notEqual(r?.type, 'straight');
});

test('三连对', () => {
  const r = identify([
    card('♠', '4'), card('♥', '4'), card('♣', '5'), card('♦', '5'), card('♠', '6'), card('♥', '6'),
  ], '2');
  assert.equal(r.type, 'consecutive_pairs');
});

test('钢板', () => {
  const r = identify([
    card('♠', '5'), card('♥', '5'), card('♣', '5'),
    card('♦', '6'), card('♠', '6'), card('♥', '6'),
  ], '2');
  assert.equal(r.type, 'plate');
});

test('四张炸弹压普通牌型', () => {
  const four = identify([card('♠', 'J'), card('♥', 'J'), card('♣', 'J'), card('♦', 'J')], '2');
  const triple = identify([card('♦', 'A'), card('♥', 'A'), card('♣', 'A')], '2');
  assert.equal(four.type, 'bomb');
  assert.ok(canBeat(four, triple));
});

test('同花顺大于五张炸弹', () => {
  const flush = identify([
    card('♠', '6'), card('♠', '7'), card('♠', '8'), card('♠', '9'), card('♠', '10'),
  ], '2');
  assert.equal(flush.type, 'bomb');
  assert.equal(flush.bombLevel, 5);
});

test('四大天王最大', () => {
  const r = identify([
    card('大', '大', 0), card('大', '大', 1), card('小', '小', 0), card('小', '小', 1),
  ], '2');
  assert.equal(r.type, 'four_kings');
});

// ─────────────────────────────────────────────────────────
// 阶段二：牌型识别加固（2026-11-30）
// 覆盖：百搭拼炸弹/顺子/同花顺、三带对、三连对边界、钢板边界、A 高低、canBeat 交叉
// ─────────────────────────────────────────────────────────

// ── 红桃级牌当百搭乘炸弹 ──
test('百搭乘炸弹：4张8 + 红桃2（level=2）= 5张炸弹', () => {
  const r = identify([
    card('♠', '8', 0), card('♣', '8', 0), card('♦', '8', 0), card('♥', '8', 0),
    card('♥', '2', 0),                       // 红桃级牌 = 百搭
  ], '2');
  assert.equal(r.type, 'bomb');
  assert.equal(r.size, 5);
  assert.equal(r.bombLevel, 4);
});

test('百搭乘炸弹：3张9 + 2张红桃级牌', () => {
  const r = identify([
    card('♠', '9', 0), card('♣', '9', 0), card('♦', '9', 0),
    card('♥', '2', 0), card('♥', '2', 1),
  ], '2');
  assert.equal(r.type, 'bomb');
  assert.equal(r.size, 5);
});

// B1 规则口径（2026-12-15）：同点数炸弹比大小时，级牌炸按级牌大小排，
// 不能按自然点数——否则「级牌=9 时 9 炸(9) 压不过 K 炸(13)」违反掼蛋规则。
// 级牌牌力值沿用 evaluation.js 唯一出口 LEVEL_CARD_VALUE(=800)；
// 普通炸仍用自然点数 RANKS.indexOf(rank)+2。该测试原为「级牌炸弹不应虚高」，
// 属口径错误（genesis 397c10b 与旧 detectBomb 同源写入），今按规则修正。
test('炸弹 power：普通炸用自然点数，级牌炸用级牌值（800）', () => {
  const bomb8 = identify([
    card('♠', '8', 0), card('♣', '8', 0), card('♦', '8', 0), card('♥', '8', 0),
  ], 'K');
  assert.equal(bomb8.power, 8);    // 普通炸：RANKS.indexOf('8')+2 = 8
  const levelBomb9 = identify([
    card('♠', '9', 0), card('♣', '9', 0), card('♦', '9', 0), card('♥', '9', 0),
  ], '9');
  assert.equal(levelBomb9.power, LEVEL_CARD_VALUE); // 级牌炸：按级牌排，不按自然点数 9
});

// ── 红桃级牌拼顺子 ──
test('百搭补顺子：3 4 6 7 + 红桃级牌 = 34567', () => {
  const r = identify([
    card('♠', '3', 0), card('♣', '4', 0), card('♦', '6', 0), card('♠', '7', 0),
    card('♥', '2', 0),
  ], '2');
  assert.equal(r.type, 'straight');
  assert.equal(r.power, 7);
});

test('百搭补顺子：10 J Q K + 红桃级牌 = 10JQKA', () => {
  const r = identify([
    card('♠', '10', 0), card('♣', 'J', 0), card('♦', 'Q', 0), card('♠', 'K', 0),
    card('♥', '2', 0),
  ], '2');
  assert.equal(r.type, 'straight');
  assert.equal(r.power, 14);
});

// ── 同花顺与百搭 ──
test('同花顺（无百搭）', () => {
  const r = identify([
    card('♠', '5', 0), card('♠', '6', 0), card('♠', '7', 0), card('♠', '8', 0), card('♠', '9', 0),
  ], '2');
  assert.equal(r.type, 'bomb');
  assert.equal(r.bombLevel, 5);
  assert.ok(r.isFlush);
});

test('同花顺 + 百搭：红桃百搭不能改变花色，用于补点数', () => {
  // 黑桃 5 6 7 9 + 红桃级牌 → 补 8，仍是同花顺（百搭不要求同花色）
  const r = identify([
    card('♠', '5', 0), card('♠', '6', 0), card('♠', '7', 0), card('♠', '9', 0),
    card('♥', '2', 0),
  ], '2');
  assert.equal(r.type, 'bomb');
  assert.equal(r.bombLevel, 5);
});

test('同花顺 vs 6张炸弹：6张炸弹更大', () => {
  const flush = identify([
    card('♠', '5', 0), card('♠', '6', 0), card('♠', '7', 0), card('♠', '8', 0), card('♠', '9', 0),
  ], '2');
  const bomb6 = identify([
    card('♠', '3', 0), card('♣', '3', 0), card('♦', '3', 0), card('♥', '3', 0),
    card('♠', '3', 1), card('♣', '3', 1),
  ], '2');
  assert.equal(bomb6.size, 6);
  assert.ok(canBeat(bomb6, flush), '6张炸弹应压过同花顺');
  assert.ok(!canBeat(flush, bomb6), '同花顺不应压过6张炸弹');
});

// ── 三带对 ──
test('三带对 333+44', () => {
  const r = identify([
    card('♠', '3', 0), card('♣', '3', 0), card('♦', '3', 0),
    card('♠', '4', 0), card('♣', '4', 0),
  ], '2');
  assert.equal(r.type, 'triple_pair');
  assert.equal(r.power, 3);
});

test('三带对 KKK+AA', () => {
  const r = identify([
    card('♠', 'K', 0), card('♣', 'K', 0), card('♦', 'K', 0),
    card('♠', 'A', 0), card('♣', 'A', 0),
  ], '2');
  assert.equal(r.type, 'triple_pair');
  assert.equal(r.power, 13);
});

test('三带对 带百搭：33 + 4 4 + 红桃级牌', () => {
  const r = identify([
    card('♠', '3', 0), card('♣', '3', 0),
    card('♠', '4', 0), card('♣', '4', 0),
    card('♥', '2', 0),
  ], '2');
  assert.equal(r.type, 'triple_pair');
});

test('三带对比大小看三张的点数，不看对子', () => {
  const a = identify([
    card('♠', '5', 0), card('♣', '5', 0), card('♦', '5', 0),
    card('♠', 'A', 0), card('♣', 'A', 0),
  ], '2');
  const b = identify([
    card('♠', '6', 0), card('♣', '6', 0), card('♦', '6', 0),
    card('♠', '2', 0), card('♣', '2', 0),
  ], '2');
  assert.equal(a.power, 5);
  assert.equal(b.power, 6);
  assert.ok(canBeat(b, a));
});

// ── 三连对边界 ──
test('三连对 556677', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '5', 0),
    card('♠', '6', 0), card('♣', '6', 0),
    card('♠', '7', 0), card('♣', '7', 0),
  ], '2');
  assert.equal(r.type, 'consecutive_pairs');
  assert.equal(r.power, 7);
});

test('三连对 含百搭', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '5', 0),
    card('♠', '6', 0), card('♣', '6', 0),
    card('♠', '7', 0), card('♥', '2', 0),
  ], '2');
  assert.equal(r.type, 'consecutive_pairs');
});

test('三连对不能跨 A（QQKKAA 成立）', () => {
  const r = identify([
    card('♠', 'Q', 0), card('♣', 'Q', 0),
    card('♠', 'K', 0), card('♣', 'K', 0),
    card('♠', 'A', 0), card('♣', 'A', 0),
  ], '2');
  assert.equal(r.type, 'consecutive_pairs');
  assert.equal(r.power, 14);
});

test('三连对 A23 不成立（A 不当小）', () => {
  const r = identify([
    card('♠', 'A', 0), card('♣', 'A', 0),
    card('♠', '2', 0), card('♣', '2', 0),
    card('♠', '3', 0), card('♣', '3', 0),
  ], '5');
  assert.equal(r, null);
});

test('4连对（8张）不是炸弹，也不是三连对', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '5', 0),
    card('♠', '6', 0), card('♣', '6', 0),
    card('♠', '7', 0), card('♣', '7', 0),
    card('♠', '8', 0), card('♣', '8', 0),
  ], '2');
  // 按通行规则：连对只有三连对（6张）这一种，8张连对不是合法牌型
  assert.notEqual(r && r.type, 'bomb');
});

// ── 钢板边界 ──
test('钢板 555666', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '5', 0), card('♦', '5', 0),
    card('♠', '6', 0), card('♣', '6', 0), card('♦', '6', 0),
  ], '2');
  assert.equal(r.type, 'plate');
  assert.equal(r.power, 6);
});

test('钢板 含百搭：55 + 666 + 红桃级牌', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '5', 0),
    card('♠', '6', 0), card('♣', '6', 0), card('♦', '6', 0),
    card('♥', '2', 0),
  ], '2');
  assert.equal(r.type, 'plate');
});

test('三连钢板 555666777（9张）应识别为 plate', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '5', 0), card('♦', '5', 0),
    card('♠', '6', 0), card('♣', '6', 0), card('♦', '6', 0),
    card('♠', '7', 0), card('♣', '7', 0), card('♦', '7', 0),
  ], '2');
  assert.ok(r, '9张三连钢板应被识别');
  assert.equal(r.type, 'plate');
});

test('钢板不连续不成立 555777', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '5', 0), card('♦', '5', 0),
    card('♠', '7', 0), card('♣', '7', 0), card('♦', '7', 0),
  ], '2');
  assert.equal(r, null);
});

// 歧义牌型：2 连续点数各 2 张 + 2 百搭 → 主牌型三连对，钢板作为候选附在 alts。
// 出牌校验（game.js）结合上一手选择能压制的候选：压钢板时应按 888999 钢板成立。
test('钢板歧义 88 99 + 2百搭：主牌型三连对，alts 含钢板 888999', () => {
  const r = identify([
    card('♠', '8', 0), card('♣', '8', 0),
    card('♦', '9', 0), card('♠', '9', 0),
    card('♥', '2', 0), card('♥', '2', 1),
  ], '2');
  assert.equal(r.type, 'consecutive_pairs');
  const plateAlt = (r.alts || []).find((a) => a.type === 'plate');
  assert.ok(plateAlt, '应附钢板候选');
  assert.equal(plateAlt.power, 9);
  // 钢板候选能压 333444（power=4）钢板
  assert.equal(canBeat(plateAlt, { type: 'plate', power: 4, size: 6 }), true);
  // 三连对主牌型压不过钢板（牌型不同）
  assert.equal(canBeat(r, { type: 'plate', power: 4, size: 6 }), false);
});

// ── 顺子 A 高低 ──
test('10JQKA 成立，A 当大', () => {
  const r = identify([
    card('♠', '10', 0), card('♣', 'J', 0), card('♦', 'Q', 0), card('♥', 'K', 0), card('♠', 'A', 0),
  ], '2');
  assert.equal(r.type, 'straight');
  assert.equal(r.power, 14);
});

test('A2345 成立，以 5 计', () => {
  const r = identify([
    card('♠', 'A', 0), card('♣', '2', 0), card('♦', '3', 0), card('♥', '4', 0), card('♠', '5', 0),
  ], 'K');
  assert.equal(r.type, 'straight');
  assert.equal(r.power, 5);
});

test('JQKA2 不成立', () => {
  const r = identify([
    card('♠', 'J', 0), card('♣', 'Q', 0), card('♦', 'K', 0), card('♥', 'A', 0), card('♠', '2', 0),
  ], '5');
  assert.equal(r, null);
});

test('QKA23 不成立', () => {
  const r = identify([
    card('♠', 'Q', 0), card('♣', 'K', 0), card('♦', 'A', 0), card('♥', '2', 0), card('♠', '3', 0),
  ], '5');
  assert.equal(r, null);
});

// ── 四大天王 / canBeat 交叉 ──
test('四大天王压一切', () => {
  const kings = identify([
    card('王', '大', 0), card('王', '大', 1), card('王', '小', 0), card('王', '小', 1),
  ], '2');
  assert.equal(kings.type, 'four_kings');
  const bomb6 = identify([
    card('♠', 'A', 0), card('♣', 'A', 0), card('♦', 'A', 0), card('♥', 'A', 0),
    card('♠', 'A', 1), card('♣', 'A', 1),
  ], '2');
  assert.ok(canBeat(kings, bomb6));
});

test('同花顺压 5张炸弹', () => {
  const flush = identify([
    card('♠', '5', 0), card('♠', '6', 0), card('♠', '7', 0), card('♠', '8', 0), card('♠', '9', 0),
  ], '2');
  const bomb5 = identify([
    card('♥', '3', 0), card('♥', '3', 1), card('♥', '3', 2), card('♥', '3', 3),
    card('♦', '3', 0),
  ], '2');
  // 5张炸弹 bombLevel 4 < 同花顺 5
  assert.equal(bomb5.bombLevel, 4);
  assert.ok(canBeat(flush, bomb5));
  assert.ok(!canBeat(bomb5, flush));
});

// B1 规则补正（2026-12-15）：此例旧断言「级牌 2 炸 power=2、A 炸压 2 炸」是
// 与 B1 同源的口径错误——级牌炸必须按级牌大小参赛。级牌=2 时，2 炸高于 A 炸。
// 与上面「级牌=9 时 9 炸压 K 炸」为同一规则的两个方向。
test('级牌炸 vs 普通炸：同张数时级牌炸按级牌大小参赛（高于 A 炸）', () => {
  const lvlBomb = identify([
    card('♠', '2', 0), card('♣', '2', 0), card('♦', '2', 0), card('♥', '2', 0),
  ], '2');
  const aBomb = identify([
    card('♠', 'A', 0), card('♣', 'A', 0), card('♦', 'A', 0), card('♥', 'A', 0),
  ], '2');
  assert.equal(lvlBomb.power, LEVEL_CARD_VALUE, '级牌炸 power 取级牌值 800');
  assert.equal(aBomb.power, 14);          // 普通炸仍用自然点数
  assert.ok(canBeat(lvlBomb, aBomb), '级牌炸应压过 A 炸');
  assert.ok(!canBeat(aBomb, lvlBomb));
});

test('非同类牌型不能压', () => {
  const pair = identify([card('♠', 'A', 0), card('♣', 'A', 0)], '2');
  const triple = identify([card('♠', '3', 0), card('♣', '3', 0), card('♦', '3', 0)], '2');
  assert.ok(!canBeat(pair, triple));
});

test('单张大小：级牌 > A > K', () => {
  const lv = identify([card('♠', '2', 0)], '2');
  const a = identify([card('♠', 'A', 0)], '2');
  const k = identify([card('♠', 'K', 0)], '2');
  assert.ok(canBeat(lv, a));
  assert.ok(canBeat(a, k));
});

// ── 补充：百搭与同花顺的花色语义 ──
test('同花顺不能用百搭去凑非红桃花色以外的花色一致性', () => {
  // 4 张黑桃 + 1 张红桃百搭：百搭只补点数，不改变「同花色」判定
  // 规则：百搭可当任意牌，所以这手应成立为同花顺
  const r = identify([
    card('♠', '6', 0), card('♠', '7', 0), card('♠', '8', 0), card('♠', '10', 0),
    card('♥', '2', 0),
  ], '2');
  assert.equal(r.type, 'bomb');
  assert.equal(r.bombLevel, 5);
});

test('两张百搭 + 3 张同花连续仍可成同花顺', () => {
  const r = identify([
    card('♠', '5', 0), card('♠', '6', 0), card('♠', '7', 0),
    card('♥', '2', 0), card('♥', '2', 1),
  ], '2');
  assert.ok(r, '应有识别结果');
});

// ── 补充：炸弹性状边界 ──
test('4 张不同花色不是炸弹（如 4 张不同点数）', () => {
  const r = identify([
    card('♠', '5', 0), card('♣', '6', 0), card('♦', '7', 0), card('♥', '8', 0),
  ], '2');
  assert.notEqual(r && r.type, 'bomb');
});

test('8 张同点是炸弹（两副牌最多 8 张同点，不含王）', () => {
  const r = identify([
    card('♠', '9', 0), card('♣', '9', 0), card('♦', '9', 0), card('♥', '9', 0),
    card('♠', '9', 1), card('♣', '9', 1), card('♦', '9', 1), card('♥', '9', 1),
  ], 'K');
  assert.equal(r.type, 'bomb');
  assert.equal(r.size, 8);
});

test('5 张炸弹 bombLevel=4，6 张 bombLevel=6', () => {
  const b5 = identify([
    card('♠', '7', 0), card('♣', '7', 0), card('♦', '7', 0), card('♥', '7', 0),
    card('♠', '7', 1),
  ], '2');
  const b6 = identify([
    card('♠', '7', 0), card('♣', '7', 0), card('♦', '7', 0), card('♥', '7', 0),
    card('♠', '7', 1), card('♣', '7', 1),
  ], '2');
  assert.equal(b5.bombLevel, 4);
  assert.equal(b6.bombLevel, 6);
  assert.ok(canBeat(b6, b5));
});

// ── 补充：百搭数量限制 ──
test('单张红桃级牌是级牌单张（不是万能被吃掉）', () => {
  const r = identify([card('♥', '2', 0)], '2');
  assert.equal(r.type, 'single');
});

test('对子：红桃级牌 + A 成立（百搭可当 A）', () => {
  const r = identify([card('♥', '2', 0), card('♠', 'A', 0)], '2');
  assert.equal(r.type, 'pair');
  assert.equal(r.power, 14);   // 按 A 计
});

test('三同张：两张 A + 红桃级牌 成立', () => {
  const r = identify([card('♠', 'A', 0), card('♣', 'A', 0), card('♥', '2', 0)], '2');
  assert.equal(r.type, 'triple');
});

// ── 补充：非法输入 ──
test('空数组返回 null', () => {
  assert.equal(identify([], '2'), null);
});

test('null 输入返回 null', () => {
  assert.equal(identify(null, '2'), null);
});

test('7 张散牌不是任何牌型', () => {
  const r = identify([
    card('♠', '3', 0), card('♣', '5', 0), card('♦', '7', 0), card('♥', '9', 0),
    card('♠', 'J', 0), card('♣', 'K', 0), card('♦', 'A', 0),
  ], '2');
  assert.equal(r, null);
});

test('4 张连续单牌不是顺子（张数不对）', () => {
  const r = identify([
    card('♠', '3', 0), card('♣', '4', 0), card('♦', '5', 0), card('♥', '6', 0),
  ], '2');
  assert.equal(r, null);
});

test('6 张连续单牌不是牌型', () => {
  const r = identify([
    card('♠', '3', 0), card('♣', '4', 0), card('♦', '5', 0),
    card('♥', '6', 0), card('♠', '7', 0), card('♣', '8', 0),
  ], '2');
  assert.equal(r, null);
});

test('canBeat: hand 为 null 时返回 false', () => {
  const prev = identify([card('♠', 'A', 0)], '2');
  assert.equal(canBeat(null, prev), false);
});

// ─────────────────────────────────────────────────────────
// 回归：三带对顺序无关（2026-12-10）
// 旧实现按 Map 插入顺序取第一个点数当三张，同一手牌换顺序
// 会翻转 power，导致「同组牌不同顺序显示不同合法结果」。
// 新规则：枚举所有 (三张, 对子) 组合，取三张 power 最大者。
// ─────────────────────────────────────────────────────────

test('三带对 55+66+♥9 两种顺序 type/power 完全一致且取大（power=6）', () => {
  const a = identify([
    card('♠', '5'), card('♣', '5'), card('♠', '6'), card('♣', '6'), card('♥', '9'),
  ], '9');
  const b = identify([
    card('♠', '6'), card('♣', '6'), card('♠', '5'), card('♣', '5'), card('♥', '9'),
  ], '9');
  assert.ok(a, '第一种顺序应识别为三带对');
  assert.ok(b, '第二种顺序应识别为三带对');
  assert.equal(a.type, 'triple_pair');
  assert.equal(b.type, 'triple_pair');
  assert.equal(a.power, 6, '应取点数大的 6 当三张');
  assert.equal(b.power, 6, '换顺序仍应取 6 当三张');
  assert.deepEqual({ type: a.type, power: a.power }, { type: b.type, power: b.power });
});

test('三带对两种顺序 canBeat 一致：都管得上 prev power=5', () => {
  const a = identify([
    card('♠', '5'), card('♣', '5'), card('♠', '6'), card('♣', '6'), card('♥', '9'),
  ], '9');
  const b = identify([
    card('♠', '6'), card('♣', '6'), card('♠', '5'), card('♣', '5'), card('♥', '9'),
  ], '9');
  const prev = { type: 'triple_pair', power: 5 };
  assert.equal(canBeat(a, prev), true, '5 在前也应能管上 power=5');
  assert.equal(canBeat(b, prev), true, '6 在前也应能管上 power=5');
  assert.equal(canBeat(a, prev), canBeat(b, prev));
});

// 2026-12-10 规则补正：三带对可带“对小王/对大王”（牌点相同=合法对子），
// 不可带“大王+小王”混搭（牌点不同）；百搭不可配王。依据国家/江苏掼蛋规则。
test('三带对：三张级牌 + 对小王 合法（power=级牌9）', () => {
  const r = identify([
    card('♠', '9'), card('♣', '9'), card('♦', '9'),
    card('小', '小', 0), card('小', '小', 1),
  ], '9');
  assert.ok(r, '三带对带对小王应合法');
  assert.equal(r.type, 'triple_pair');
  assert.equal(r.power, 800, '级牌三张 power=800');
});

test('三带对：三张普通牌 + 对大王 合法且换顺序一致', () => {
  const a = identify([
    card('♠', '5'), card('♣', '5'), card('♦', '5'),
    card('大', '大', 0), card('大', '大', 1),
  ], '9');
  const b = identify([
    card('大', '大', 0), card('大', '大', 1),
    card('♠', '5'), card('♣', '5'), card('♦', '5'),
  ], '9');
  assert.ok(a && b);
  assert.equal(a.type, 'triple_pair');
  assert.deepEqual({ type: a.type, power: a.power }, { type: b.type, power: b.power });
});

test('三带对：大王+小王混搭非法（牌点不同，不构成对子）', () => {
  const r = identify([
    card('♠', '5'), card('♣', '5'), card('♦', '5'),
    card('大', '大', 0), card('小', '小', 0),
  ], '9');
  assert.equal(r, null);
});

test('三带对：2小王 + 三张5 = 合法三带对（带对小王）', () => {
  const r = identify([
    card('小', '小', 0), card('小', '小', 1),
    card('♠', '5'), card('♣', '5'), card('♦', '5'),
  ], '9');
  assert.ok(r);
  assert.equal(r.type, 'triple_pair');
});

test('百搭不可配王：2小王 + ♥级牌 不构成三同张', () => {
  const r = identify([
    card('小', '小', 0), card('小', '小', 1), card('♥', '9'),
  ], '9');
  assert.equal(r, null);
});

// ── 连对 / 钢板顺序敏感性审查的回归锁定 ──
// 审查结论：这两类的 power 由 groupByRank 分出的「全部点数集合」排序后
// 决定，不取「第一个出现的点数」；wild 总数恰好等于所需补位数，贪心
// 分配顺序不影响最终点数集合，因此不存在同组牌换序翻转 power 的问题。
// 以下测试锁定该结论。

test('三连对含百搭：换顺序 type/power 不变', () => {
  const base = [
    card('♠', '5'), card('♣', '5'),
    card('♠', '6'), card('♣', '6'),
    card('♠', '7'), card('♥', '9'), // 红桃级牌 = 百搭
  ];
  const a = identify(base, '9');
  const b = identify([...base].reverse(), '9');
  assert.ok(a && b);
  assert.equal(a.type, 'consecutive_pairs');
  assert.deepEqual(
    { type: a.type, power: a.power },
    { type: b.type, power: b.power },
  );
});

test('钢板含百搭：换顺序 type/power 不变', () => {
  const base = [
    card('♠', '5'), card('♣', '5'),
    card('♠', '6'), card('♣', '6'), card('♦', '6'),
    card('♥', '9'), // 红桃级牌 = 百搭
  ];
  const a = identify(base, '9');
  const b = identify([...base].reverse(), '9');
  assert.ok(a && b);
  assert.equal(a.type, 'plate');
  assert.deepEqual(
    { type: a.type, power: a.power, size: a.size },
    { type: b.type, power: b.power, size: b.size },
  );
});
