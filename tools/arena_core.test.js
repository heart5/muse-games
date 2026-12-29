// arena_core.runGame 贡还链路回归：默认逐字节等价旧路径（无贡还），
// opts.withTribute=true 时经 seeding 局 → createGame(lastResult) 真跑 PHASE.TRIBUTE，
// 且按座位切 env 在还贡节点真实生效（C4「零贡还 + 死开关」双回归，纯离线不依赖 7101）。
import { test } from 'node:test';
import assert from 'node:assert';
import { runGame } from './arena_core.mjs';
import { collideSeed } from './eval_core.mjs';
import { registerEngine } from '../games/guandan/engines/index.js';
import { aiTributeCard } from '../games/guandan/game.js';
import { chooseTributeAction } from '../games/guandan/tribute.js';
import { decide as v2Decide } from '../games/guandan/engines/v2.js';

test('arena_core 默认路径不进贡还阶段（旧行为零变化）', () => {
  const r = runGame(collideSeed(0, 5), [2, 2, 2, 2], 'tribute-probe',
    { flag: 'GD_TEST_TRIBUTE', even: '1', odd: '0' });
  assert.ok(r.game && !r.err);
  assert.deepEqual(r.game.tributeLog, []);
  assert.equal(r.game.history.filter((h) => h.action === 'return').length, 0);
});

// 纯离线探针引擎：decideTribute 每次实时读 process.env.GD_TEST_TRIBUTE，
// 与 C4 的 GD_V3_TRIBUTE_REUSE 同为 per-decision 读取时机。
registerEngine({
  id: 'tribute-probe',
  name: 'tribute-probe',
  decide: (game, seat, tier, styleKnobs) => v2Decide(game, seat, tier, styleKnobs),
  decideTribute: (game, seat) => (process.env.GD_TEST_TRIBUTE === '1'
    ? (game.tributeTask?.kind === 'return' ? chooseTributeAction(game, seat) : null)
    : null),
});

test('arena_core withTribute=true 真跑进贡/还贡，按座位切 env 产出不同选牌', () => {
  let pairsWithReturn = 0, pairsWithDiff = 0;
  for (let i = 0; i < 12 && pairsWithDiff < 1; i++) {
    const seed = collideSeed(i, 5);
    const arms = [];
    for (const onEven of [true, false]) {
      const flag = { flag: 'GD_TEST_TRIBUTE', even: onEven ? '1' : '0', odd: onEven ? '0' : '1' };
      const r = runGame(seed, [2, 2, 2, 2], 'tribute-probe', flag, false, null, null, { withTribute: true });
      assert.ok(r.game && !r.err, `withTribute arm err=${r.err}`);
      arms.push({
        tribute: r.game.history.filter((h) => h.action === 'tribute'),
        returns: r.game.history.filter((h) => h.action === 'return'),
      });
    }
    const retA = arms[0].returns, retB = arms[1].returns;
    assert.ok(arms[0].tribute.length > 0 || arms[1].tribute.length > 0, 'seeding 后应产生进贡');
    if (retA.length > 0 && retB.length > 0) {
      pairsWithReturn++;
      if (JSON.stringify(retA) !== JSON.stringify(retB)) pairsWithDiff++;
    }
  }
  assert.ok(pairsWithReturn > 0, '至少一对走到还贡');
  assert.ok(pairsWithDiff > 0, 'ON/OFF 在还贡节点应产出不同选牌（按座位切值回归）');
});
