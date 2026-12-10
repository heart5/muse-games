// 贡还能力积木的单测：验证它是独立模块、逐字等价、且 tribute.js 兼容 re-export。
import { test } from 'node:test';
import assert from 'node:assert';
import { buildDeck } from '../rules.js';
import { chooseReturn as fromCap, chooseTributeAction } from './tribute_strategy.js';
import { chooseReturn as fromTrib } from '../tribute.js';

const DECK = buildDeck();
function mul(s) {
  let a = (s >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('能力模块与 tribute.js re-export 是同一个函数（零行为变化保证）', () => {
  assert.equal(fromCap, fromTrib, 'tribute.js 必须 re-export 同一实现，不得各自复制');
});

test('批量局面：能力模块输出稳定可复现', () => {
  const r = mul(999);
  const sig = (a) => (a ? (a.card?.id || '?') + '|' + a.reason : 'null');
  for (let i = 0; i < 100; i++) {
    const hand = [...DECK].sort(() => r() - 0.5).slice(0, 12);
    const g = { hands: [[], [], [], []], level: String(2 + (i % 4)) };
    g.hands[0] = hand;
    // 同一局面两次调用必须一致（纯函数、无隐藏状态）
    assert.equal(sig(fromCap(g, 0, 2)), sig(fromCap(g, 0, 2)));
  }
});

test('策略入口：进贡返回 null，还贡返回 {card, reason}', () => {
  const g = {
    hands: [[...DECK].slice(0, 14), [], [], []],
    level: '2',
    tributeTask: { from: 0, to: 2, kind: 'tribute' },
  };
  assert.equal(chooseTributeAction(g, 0), null, '进贡无选择权');
  g.tributeTask.kind = 'return';
  const r = chooseTributeAction(g, 0);
  assert.ok(r && r.card, '还贡应返回一张牌');
  assert.ok(typeof r.reason === 'string', '还贡应带 reason');
});

test('非本人任务返回 null', () => {
  const g = {
    hands: [[...DECK].slice(0, 14), [], [], []],
    level: '2',
    tributeTask: { from: 1, to: 3, kind: 'return' },
  };
  assert.equal(chooseTributeAction(g, 0), null);
});
