// 校验引擎内 featB35 与训练侧 bline_feat 的 featB35 输出一致（防双拷贝漂移）
import { featB35 as fTools } from './bline_feat.mjs';
import { featB35 as fEngine } from '../games/guandan/engines/v2/featB35.js';
const row = {
  seat: 0, level: '2',
  hand: ['♠5_0','♦5_1','♣5_0','♥6_1','♦6_0','♠6_0','♣K_1','♦8_0'],
  prevPlay: { type: 'pair', power: 8, size: 2 },
  lastPlaySeat: 1,
  played: ['♦2_0','♠2_0','♥3_0','♦3_1','♣4_0'],
  partnerHand: ['♥7_1','♣7_0','♠8_0'],
  opponentsHands: [['♣A_1','♥4_0','♠4_1','joker_small_0'], ['♣9_1','♦4_0','♥9_0','♦K_1','♠2_1']],
};
let bad = 0;
for (const oppLen of [4, 5, 12, 27]) {
  for (const otherLen of [3, 9, 20]) {
    const a = fTools(row, oppLen, otherLen);
    const b = fEngine(row, oppLen, otherLen);
    if (a.length !== b.length || a.some((v, i) => Math.abs(v - b[i]) > 1e-12)) { bad++; console.log(`MISMATCH oppLen=${oppLen} otherLen=${otherLen}`); }
  }
}
console.log(bad === 0 ? '✅ 两份 featB35 完全一致' : `✗ ${bad} 组不一致`);
