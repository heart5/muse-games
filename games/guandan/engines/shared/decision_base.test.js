// 共享决策基座单测：锁定"从 v1 逐字迁出、v1/v2 共用"的可审计契约。
import { test } from 'node:test';
import assert from 'node:assert';
import {
  CFG, tierCfg, effectiveCfg, TYPE_HARDNESS, BOMB_TYPES, isBombType,
  shouldYieldToPartner,
} from './decision_base.js';
import { CFG as v1CFG, shouldYieldToPartner as v1Yield } from '../v1/decision.js';

test('v1 decision re-export 的 CFG 与共享基座是同一对象（零行为变化）', () => {
  assert.equal(v1CFG, CFG);
  assert.equal(v1Yield, shouldYieldToPartner);
});

test('五档 CFG 关键字段锁定（防搬迁手抖改数值）', () => {
  assert.equal(CFG[2].bombFloor, 0.80);
  assert.equal(CFG[3].blockAt, 3);
  assert.equal(CFG[4].mcts, true);
  assert.equal(CFG[5].belief, true);
  assert.equal(CFG[5].thrift, 0.2);
  assert.equal(TYPE_HARDNESS.plate, 5);
  assert.deepEqual([...BOMB_TYPES], ['bomb', 'four_kings', 'straight_flush']);
  assert.equal(isBombType('straight_flush'), true);
  assert.equal(isBombType('pair'), false);
});

test('tierCfg / effectiveCfg：档位钳制、局部覆盖、blockAt→bombGuard 联动', () => {
  assert.equal(tierCfg(99), CFG[5]);
  assert.equal(tierCfg(0), CFG[1]);  // 数字 0 钳到 1（原始逻辑：typeof number 不走 ||2）
  assert.equal(tierCfg('4'), CFG[4]);
  const e = effectiveCfg(4, { bombFloor: 0.1, blockAt: 5, unknownKey: 9, topNext: true });
  assert.equal(e.bombFloor, 0.1);
  assert.equal(e.blockAt, 5);
  assert.equal(e.bombGuard, true);
  assert.equal(e.unknownKey, undefined);
  assert.equal(e.topNext, undefined);
  assert.equal(CFG[4].bombFloor, 0.80, '覆盖不得污染全局 CFG');
});

test('shouldYieldToPartner：非队友牌面不让；队友牌面按当前口径让权', () => {
  // 注意：当前实现 playsBomb 是「函数对象」而非布尔值（IIFE 缺 ()），恒 truthy，
  // 因此队友牌面一律命中 P1「不炸队友」——这是搬迁前就存在的既有行为，
  // 本测试锁定它以保证搬迁零行为变化。修复该缺陷须另行单独变更。
  const c = (rank, suit = '♠', id = rank + suit) => ({ id, rank, suit, isJoker: false });
  const g = {
    level: '2',
    hands: [[c('3'), c('4')], [c('5'), c('6'), c('7'), c('J'), c('Q')], [c('8')], [c('9'), c('10'), c('K'), c('A'), c('2')]],
    lastPlay: { seat: 2 },  // seat0 的队友是 seat2
  };
  assert.deepEqual(shouldYieldToPartner(g, 0), { pass: true, reason: '不炸队友' });
  g.lastPlay = { seat: 1 };  // 非队友牌面
  assert.deepEqual(shouldYieldToPartner(g, 0), { pass: false });
});
