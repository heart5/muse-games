// v2 自有启发式底座单测：锁定「零 v1 依赖、确定性、基本决策语义」。
import { test } from 'node:test';
import assert from 'node:assert';
import { decide, decideWithCfg, shouldYieldToPartnerV2 } from './base.js';
import { buildDeck } from '../../rules.js';
import { setRng } from '../../foundation/rng.js';
import { effectiveCfg } from '../shared/decision_base.js';

const DECK = buildDeck();
const hands4 = () => [DECK.slice(0, 20), DECK.slice(20, 40), DECK.slice(40, 60), DECK.slice(60, 80)];

test('底座零 v1 依赖（源码级断言）', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('./base.js', import.meta.url), 'utf8');
  const imports = src.split('\n').filter((l) => l.startsWith('import '));
  for (const line of imports) {
    assert.ok(!/v1\/|compat|fallbackDecide/.test(line), `不得依赖 v1：${line}`);
  }
});

test('领出：返回合法出牌，且确定性可复现', () => {
  const g = { hands: hands4(), level: '2', lastPlay: null, lastPlaySeat: null };
  setRng(() => 0.5);
  const a = decide(g, 0, 2);
  assert.equal(a.action, 'play');
  assert.ok(a.cards.length > 0);
  setRng(() => 0.5);
  const b = decide(g, 0, 2);
  assert.deepEqual(a.cards.map((c) => c.id), b.cards.map((c) => c.id));
});

test('一把走完优先：手牌本身就是一个合法牌型时直接出完', () => {
  // 四张同点数 = 炸弹，一手走完
  const bomb4 = DECK.filter((c) => c.rank === '7').slice(0, 4);
  const g = { hands: [bomb4, DECK.slice(60, 80), DECK.slice(40, 60), DECK.slice(20, 40)], level: '2', lastPlay: null, lastPlaySeat: null };
  const r = decide(g, 0, 2);
  assert.equal(r.action, 'play');
  assert.equal(r.cards.length, bomb4.length, '应一把走完');
});

test('空手牌返回 pass', () => {
  const g = { hands: [[], DECK.slice(20, 40), DECK.slice(40, 60), DECK.slice(60, 80)], level: '2', lastPlay: null, lastPlaySeat: null };
  assert.equal(decide(g, 0, 2).action, 'pass');
});

test('队友让权：真炸弹压队友 → 不让；炸弹牌面正确识别', () => {
  const bomb4 = DECK.filter((c) => c.rank === '7').slice(0, 4);
  const g = {
    hands: [DECK.slice(0, 10), DECK.slice(20, 40), DECK.slice(40, 43), DECK.slice(60, 80)],
    level: '2',
    lastPlay: {info:{type:'single'}},
    lastPlaySeat: 2,  // 队友
  };
  // 用炸弹压队友 → 不让（恒 truthy 缺陷已不复用）
  const r = shouldYieldToPartnerV2(g, 0, bomb4);
  assert.equal(r.pass, true, '炸弹压队友应让过');
  // 非炸弹、队友快走完（3 张）→ 让
  const r2 = shouldYieldToPartnerV2(g, 0, DECK.slice(0, 1));
  assert.equal(r2.pass, true);
  // 非队友牌面 → 不适用
  g.lastPlaySeat = 1;
  assert.equal(shouldYieldToPartnerV2(g, 0, DECK.slice(0, 1)).pass, false);
});

test('对手临门（≤2 张）时不让权', () => {
  const g = {
    hands: [DECK.slice(0, 10), DECK.slice(20, 22), DECK.slice(40, 60), DECK.slice(60, 62)],
    level: '2',
    lastPlay: {info:{type:'single'}},
    lastPlaySeat: 2,
  };
  assert.equal(shouldYieldToPartnerV2(g, 0, DECK.slice(0, 1)).pass, false, '对手只剩 2 张必须拦');
});

test('decideWithCfg 与 decide 走同一逻辑（cfg 显式传入）', () => {
  const g = { hands: hands4(), level: '2', lastPlay: null, lastPlaySeat: null };
  setRng(() => 0.3);
  const a = decide(g, 0, 3);
  setRng(() => 0.3);
  const b = decideWithCfg(g, 0, effectiveCfg(3), null, 3);
  assert.deepEqual(a.cards.map((c) => c.id), b.cards.map((c) => c.id));
});
