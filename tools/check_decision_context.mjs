#!/usr/bin/env node
// 逐手记录契约自检：确认决策上下文采集/打包/还原/分析四处接口齐备且可串通。
// 不依赖 DB / 网络；作为开发期静态+冒烟自检，CI 门禁由 npm test 覆盖。
import { snapshotDecisionContext, packDecisionContext, unpackDecisionContext } from '../games/guandan/decision_context.js';
import { analyzeTurn } from '../games/guandan/analyze_turn.js';

const c = (id, rank, suit = '♠') => ({ id, rank, suit, isJoker: false });
const g = {
  level: '2', phase: 'playing',
  lastPlay: { seat: 1, cards: [c('♥2_0', '2', '♥')], info: { type: 'single', power: 800 } },
  lastPlaySeat: 1,
  hands: [
    [c('♠A_0', 'A'), c('♥2_0', '2', '♥'), c('♦3_0', '3', '♦')],
    [c('♣4_0', '4', '♣')],
    [c('♣5_0', '5', '♣')],
    [c('♠6_0', '6'), c('♠7_0', '7'), c('♠8_0', '8')],
  ],
  history: [],
};
const ctx = snapshotDecisionContext(g, 0, {
  step: 0, action: 'play', cards: [c('♠A_0', 'A')], info: { type: 'single', power: 900 },
  suggestion: { seat: 0, action: 'play', cards: ['♠A_0'] }, isHuman: true, meta: { roomId: 'room_x' },
});
const packed = packDecisionContext(ctx);
const back = unpackDecisionContext(packed, new Map(g.hands.flat().map((x) => [x.id, x])));
const res = analyzeTurn(back);
const ok = back.seat === 0 && back.cards.length === 1 && back.handBefore.length === 3
  && res.cardText === '♠A' && res.summary.includes('跟牌') && packed.handIds.length === 3;
console.log(ok
  ? `逐手记录契约自检通过：${res.cardText} / ${res.summary} / ${res.tags.length} 标签`
  : '逐手记录契约自检失败');
process.exit(ok ? 0 : 1);
