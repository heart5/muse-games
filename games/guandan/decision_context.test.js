import test from 'node:test';
import assert from 'node:assert/strict';
import { snapshotDecisionContext, packDecisionContext, unpackDecisionContext } from './decision_context.js';

const c = (id) => ({ id, rank: id.slice(-3, -2), suit: '♠', isJoker: false });

function fakeGame() {
  return {
    level: '2',
    phase: 'playing',
    lastPlay: { seat: 1, cards: [c('♥2_0')], info: { type: 'single', power: 800 } },
    lastPlaySeat: 1,
    hands: [
      [c('♠A_0'), c('♥2_0'), c('♦3_0')],
      [c('♣4_0')],
      [c('♣5_0'), c('♦5_0')],
      [c('♠6_0'), c('♠7_0'), c('♠8_0')],
    ],
    history: [],
  };
}

test('snapshot: 记录决策前完整上下文，不改 game', () => {
  const g = fakeGame();
  const before = JSON.stringify(g.hands);
  const ctx = snapshotDecisionContext(g, 0, {
    step: 0, action: 'play', cards: [c('♠A_0')],
    info: { type: 'single', power: 900 },
    suggestion: { seat: 0, action: 'play', cards: ['♠A_0'] },
    isHuman: true, meta: { roomId: 'room_1', engine: 'v2', aiTier: 5, userId: 7 },
  });
  assert.equal(JSON.stringify(g.hands), before, '不得改动 game');
  assert.equal(ctx.seq, 0);
  assert.equal(ctx.seat, 0);
  assert.equal(ctx.isLead, false);
  assert.equal(ctx.prevSeat, 1);
  assert.deepEqual(ctx.handsLeft, [3, 1, 2, 3]);
  assert.equal(ctx.partnerSeat, 2);
  assert.equal(ctx.isHuman, true);
  assert.deepEqual(ctx.suggestion.cardIds, ['♠A_0']);
  assert.equal(ctx.meta.engine, 'v2');
  assert.ok(ctx.at, '有采集时间');
});

test('snapshot: 领出判定与空 suggestion', () => {
  const g = fakeGame();
  g.lastPlay = null;
  g.lastPlaySeat = null;
  const ctx = snapshotDecisionContext(g, 2, { step: 5, action: 'play', cards: [c('♣5_0')], info: null });
  assert.equal(ctx.isLead, true);
  assert.equal(ctx.prevInfo, null);
  assert.equal(ctx.suggestion, null);
  assert.equal(ctx.isHuman, false);
});

test('pack/unpack 往返：只留 id，可还原为 analyzeTurn 结构', () => {
  const g = fakeGame();
  const ctx = snapshotDecisionContext(g, 0, {
    step: 3, action: 'play', cards: [c('♠A_0')],
    info: { type: 'single', power: 900 },
    suggestion: { seat: 0, action: 'play', cards: ['♠A_0'] },
    isHuman: true,
  });
  const packed = packDecisionContext(ctx);
  assert.ok(!('handBefore' in packed), '打包后不含完整手牌对象');
  assert.deepEqual(packed.handIds, ['♠A_0', '♥2_0', '♦3_0']);

  const byId = new Map();
  for (const h of g.hands) for (const card of h) byId.set(card.id, card);
  const back = unpackDecisionContext(packed, byId);
  assert.equal(back.cards.length, 1);
  assert.equal(back.cards[0].id, '♠A_0');
  assert.equal(back.handBefore.length, 3);
  assert.deepEqual(back.handsLeft, [3, 1, 2, 3]);
  assert.equal(back.suggestion.action, 'play');
  assert.equal(back.isHuman, true);
});

test('unpack: 老库缺字段走缺省', () => {
  const back = unpackDecisionContext({ seq: 1, seat: 2, action: 'pass' }, null);
  assert.equal(back.seat, 2);
  assert.equal(back.partnerSeat, 0);
  assert.deepEqual(back.handsLeft, [0, 0, 0, 0]);
  assert.deepEqual(back.cards, []);
  assert.equal(back.level, '2');
});

test('v3 熔断可观测性：仅熔断回退时落标记，正常决策无此键', () => {
  const g = fakeGame();
  // 正常决策：不传 v3Fallback → meta 无标记
  const normal = snapshotDecisionContext(g, 0, { step: 0, action: 'pass', isHuman: false });
  assert.equal(normal.meta.v3Fallback, undefined, '正常决策不应有 v3Fallback');
  assert.equal(normal.meta.v3FuseOpens, undefined, '正常决策不应有 v3FuseOpens');
  // 熔断回退：传标记 → meta 落库（pack→unpack 往返也保留）
  const fused = snapshotDecisionContext(g, 0, {
    step: 0, action: 'pass', isHuman: false,
    v3Fallback: { kind: 'fuse', opens: 3 },
  });
  assert.equal(fused.meta.v3Fallback, 'fuse');
  assert.equal(fused.meta.v3FuseOpens, 3);
  const packed = packDecisionContext(fused);
  const back = unpackDecisionContext(packed, null);
  assert.equal(back.meta.v3Fallback, 'fuse', 'pack/unpack 往返保留熔断标记');
  assert.equal(back.meta.v3FuseOpens, 3);
});

test('P3 可观测性：v3L0Post / tributeSource 仅非 null 时落 meta，无标记路径逐字节等价', () => {
  const g = fakeGame();
  const base = snapshotDecisionContext(g, 0, { step: 0, action: 'pass', isHuman: false });
  assert.ok(!('v3L0Post' in base.meta), '默认无 v3L0Post 键');
  assert.ok(!('tributeSource' in base.meta), '默认无 tributeSource 键');
  assert.deepEqual(base.meta, {
    roomId: null, engine: null, aiTier: null, isAI: false, userId: null,
  }, '未提供新观测字段时 meta 与旧结构完全一致');

  // 显式 null / undefined 同样不落键
  const explicitNull = snapshotDecisionContext(g, 0, {
    step: 0, action: 'pass', isHuman: false, v3L0Post: null, tributeSource: null,
  });
  assert.deepEqual(explicitNull.meta, base.meta);

  // L0 后处理标签：P0~P3 四个标签原样落库，pack/unpack 往返保留
  for (const label of ['yield-finish', 'yield-bomb', 'no-lead-bomb', 'no-overbomb']) {
    const ctx = snapshotDecisionContext(g, 0, {
      step: 0, action: 'pass', isHuman: false, v3L0Post: label,
    });
    assert.equal(ctx.meta.v3L0Post, label);
    assert.ok(!('tributeSource' in ctx.meta));
    const back = unpackDecisionContext(packDecisionContext(ctx), null);
    assert.equal(back.meta.v3L0Post, label, `pack/unpack 保留 ${label}`);
  }

  // 贡还决策来源：两种来源原样落库，且与 v3Fallback 共存互不干扰
  const shared = snapshotDecisionContext(g, 0, {
    step: 0, action: 'return', isHuman: false, tributeSource: 'shared-tribute-strategy',
  });
  assert.equal(shared.meta.tributeSource, 'shared-tribute-strategy');
  assert.ok(!('v3L0Post' in shared.meta));
  assert.equal(unpackDecisionContext(packDecisionContext(shared), null).meta.tributeSource, 'shared-tribute-strategy');

  const fallback = snapshotDecisionContext(g, 0, {
    step: 0, action: 'tribute', isHuman: false,
    v3Fallback: { kind: 'tribute' }, tributeSource: 'aiTributeCard-fallback',
  });
  assert.equal(fallback.meta.tributeSource, 'aiTributeCard-fallback');
  assert.equal(fallback.meta.v3Fallback, 'tribute');
});

test('v3SanitizeReject 仅 sanitize 回退且有 rejectKind 时落 meta（纯观测）', () => {
  const g = fakeGame();
  const noKey = snapshotDecisionContext(g, 0, { step: 0, action: 'pass', isHuman: false });
  assert.ok(!('v3SanitizeReject' in noKey.meta), '默认无 v3SanitizeReject 键');
  const withReject = snapshotDecisionContext(g, 0, {
    step: 0, action: 'pass', isHuman: false,
    v3Fallback: { kind: 'sanitize', sanitizeReject: 'cannot-beat' },
  });
  assert.equal(withReject.meta.v3Fallback, 'sanitize');
  assert.equal(withReject.meta.v3SanitizeReject, 'cannot-beat');
  const packed = packDecisionContext(withReject);
  const back = unpackDecisionContext(packed, null);
  assert.equal(back.meta.v3SanitizeReject, 'cannot-beat');
});
