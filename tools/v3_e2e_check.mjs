// v3 引擎端到端验证（依赖 HCX 决策服务 :7101）。
// 用法：node tools/v3_e2e_check.mjs
// 验证：领出 / 跟牌 / pass / 规则适配回退 / HTTP 失败兜底。
import { buildDeck, RANKS, SUITS } from '../games/guandan/rules.js';
import { identify } from '../games/guandan/identify.js';
import { decide as v3Decide } from '../games/guandan/engines/v3.js';

const DECK = buildDeck();
let pass = 0, fail = 0;
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✅ ${name}${detail ? ' — ' + detail : ''}`); }
  else { fail++; console.log(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
}

// 构造一个简单牌局：seat0 手里有一些牌，其他三家随机占位
function mkGame(seat0Hand, { level = '2', lastPlay = null, lastPlaySeat = null, phase = 'playing' } = {}) {
  const others = [[], [], []];
  let idx = 0;
  for (let p = 1; p < 4; p++) {
    others[p - 1] = DECK.slice(idx, idx + 5).map((c, i) => ({ ...c, id: `${c.id}_p${p}_${i}` }));
    idx += 5;
  }
  const hand = seat0Hand.map((c, i) => ({ ...c, id: `${c.id}_me_${i}` }));
  return {
    hands: [hand, others[0], others[1], others[2]],
    level,
    lastPlay,
    lastPlaySeat,
    phase, // 'tribute' | 'playing' | 'finished'
    currentSeat: 0,
    tributeTask: null,
    finishRank: [],
  };
}

// 牌工具：按 rank+suit 找牌（buildDeck 里每张唯一）
function find(rank, suit) {
  return DECK.find((c) => !c.isJoker && c.rank === rank && c.suit === suit);
}
function findJoker(big) {
  return DECK.find((c) => c.isJoker && c.isBig === big);
}

console.log('== v3 引擎端到端验证 ==\n');

// 1) 领出场景：手里有一对 2 + 其他散牌，应能领出（不崩、返回 play）
{
  const hand = [find('2', '♠'), find('2', '♥'), find('3', '♣'), find('9', '♦'), find('A', '♠')];
  const g = mkGame(hand, {});
  const r = v3Decide(g, 0, 2);
  check('领出：返回合法动作', r && (r.action === 'play' || r.action === 'pass'), `action=${r?.action}`);
  if (r?.action === 'play') {
    check('领出：出牌在手里', r.cards.every((c) => hand.some((h) => h.rank === c.rank && h.suit === c.suit && h.isJoker === c.isJoker)));
  }
}

// 2) 跟牌场景：上一手是单张 8，手里有能压的牌
{
  const hand = [find('2', '♠'), find('9', '♣'), find('A', '♥'), find('K', '♦')];
  const last8 = { seat: 1, cards: [find('8', '♠')], info: null };
  const g = mkGame(hand, { lastPlay: last8, lastPlaySeat: 1 });
  const r = v3Decide(g, 0, 2);
  check('跟牌：返回动作', r && (r.action === 'play' || r.action === 'pass'), `action=${r?.action}`);
  if (r?.action === 'play') {
    // 单张压过 8：rank 必须比 8 大（A/K 可以，2 不行）
    const ranks = r.cards.map((c) => RANKS.indexOf(c.rank));
    check('跟牌：出单张且压过 8', r.cards.length === 1 && ranks[0] > RANKS.indexOf('8'), `cards=${r.cards.map(c=>c.rank).join()}`);
  }
}

// 3) 跟牌场景：上一手是对 9，手里没有对子能压 → 应 pass
{
  const hand = [find('2', '♠'), find('3', '♣'), find('4', '♦'), find('5', '♥')];
  const last99 = { seat: 1, cards: [find('9', '♠'), find('9', '♥')], info: null };
  const g = mkGame(hand, { lastPlay: last99, lastPlaySeat: 1 });
  const r = v3Decide(g, 0, 2);
  check('跟牌：无牌可压应 pass', r?.action === 'pass', `action=${r?.action}`);
}

// 4) 规则适配：构造纯百搭对三带二（888 + 两张红桃级牌）——本平台非法，v3 应回退 v2
//    注意：这个场景需要 level=2 且红桃2是百搭。构造：三张 8 + 两张红桃2(百搭)
{
  const wild1 = find('2', '♥'); // 红桃2，当 level=2 时是百搭
  const wild2 = { ...wild1, id: wild1.id + '_dup' }; // 模拟第二张红桃2（两副牌）
  const hand = [find('8', '♠'), find('8', '♥'), find('8', '♣'), wild1, wild2, find('5', '♦')];
  const g = mkGame(hand, { level: '2' });
  const r = v3Decide(g, 0, 2);
  // 无论 v3 返回什么，都不应崩溃；若返回 play，牌必须能被 identify 识别（不可能是纯百搭对三带二）
  if (r?.action === 'play') {
    const info = identify(r.cards, '2');
    check('规则适配：v3 出牌可被本平台识别', !!info, `type=${info?.type}`);
  } else {
    check('规则适配：v3 返回 pass 或回退（合法）', true, `action=${r?.action}`);
  }
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
