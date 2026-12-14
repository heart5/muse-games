// v2 自有客观牌型属性与让权口径（从 engines/shared/decision_base.js 逐字快照）。
//
// ── 为什么独立 ──────────────────────────────────────────────────────
// 2026-12-14「两引擎彻底解耦」最后一步：v2 生产源码不再 import decision_base.js，
// 该文件变为 v1 独占。mcts.js 早已不反向依赖 decision_base（让权由引擎经 policy 注入），
// 因此这是 v2 侧最后一条直接边。
//
// ── 快照来源（逐字迁移，零行为变化）────────────────────────────────
//   · shared/decision_base.js:66-67  BOMB_TYPES / isBombType
//   · shared/decision_base.js:32-33  TYPE_HARDNESS
//   · shared/decision_base.js:81-136 shouldYieldToPartner（v1 让权口径）
// 注：CFG/tierCfg/effectiveCfg 已在上一轮解耦到 v2/cfg.js，不在本文件。
//
// ⚠️ 解耦代价：shouldYieldToPartner 现在是 v1/v2 两份快照，未来 v1 改让权规则
// 不会自动同步到 v2。2026-12-14 A/B 已确认 v2 维持 v1 口径是有益配合，故固化于此。
// 环境变量 GD_FIX_YIELD_BOMB 的语义随快照保留（默认 0 = 保留原行为）。

// 牌型的「难压程度」：越难被压，领出时越有价值（原 decision.js:32-34）
const TYPE_HARDNESS = {
  plate: 5, consecutive_pairs: 4, straight: 3, triple: 2, pair: 1, single: 0,
};

const BOMB_TYPES = new Set(['bomb', 'four_kings', 'straight_flush']);
function isBombType(t) { return t === 'bomb' || t === 'four_kings' || t === 'straight_flush'; }

/**
 * 队友让权判定（统一口径，2026-12-03）。
 * 背景：三层引擎原先各用「队友手牌 <= 5/6 才让」的粗糙阈值，导致
 * 每局平均 4 次同队互压，甚至出现「用炸弹炸队友的顺子」。
 *
 * 三条硬规则（任一命中即让过）：
 *   P1 绝不炸队友：队友持有当前最大牌时，炸弹一律不出（除非能一把走完）；
 *   P2 队友安全时让权：场上对手最少手牌 >= 队友手牌，队友没有被打压的风险；
 *   P3 队友快走完：队友手牌 <= 5 张（原有规则，保留）。
 *
 * @returns {{pass: boolean, reason?: string}}
 */
export function shouldYieldToPartner(game, seat, playCards = null) {
  const partner = (seat + 2) % 4;
  const lp = game.lastPlay;
  if (!lp || lp.seat !== partner) return { pass: false };   // 不是队友的牌面，不适用
  const partnerHand = (game.hands[partner] || []).length;
  const myHand = (game.hands[seat] || []).length;
  // 精准识别炸弹：优先看牌型 info.type；无 info 时按「同点数 4 张及以上」判断，
  // 不能用「张数 >= 4」——顺子/钢板/连对也会超过 4 张，会被误判。
  const playsBombCheck = () => {
    if (!Array.isArray(playCards) || playCards.length < 4) return false;
    if (playCards.info && playCards.info.type) return BOMB_TYPES.has(playCards.info.type);
    const real = playCards.filter((c) => !(c.suit === '♥' && String(c.rank) === String(game.level)));
    const ranks = new Set(real.map((c) => String(c.rank)));
    return ranks.size === 1 && playCards.length >= 4;   // 四张及以上同点数
  };
  // 2026-12-11 缺陷修复（实验开关 GD_FIX_YIELD_BOMB，默认 0 = 保留原行为）：
  //   原代码把 IIFE 赋给 playsBomb 却漏了调用括号 ()，得到的是函数对象、恒 truthy，
  //   导致「绝不炸队友」分支永远命中——队友领出时无条件让权，哪怕手里不是炸弹、
  //   哪怕对手临门也不拦。这正是"残局不顶牌"的一个真实机制。
  //   关：playsBomb = 函数对象（truthy），与修复前逐字节等价；
  //   开：playsBomb = playsBombCheck() 的布尔结果，按真实牌型判断。
  const playsBomb = process.env.GD_FIX_YIELD_BOMB === '1'
    ? playsBombCheck()
    : playsBombCheck;

  // P0 能一把走完 → 通常不让（但要区分：抢走队友的牌权可能不划算）
  //   掼蛋按队伍升级：自己头游 + 队友二游 = 升 3 级，与「队友头游 + 自己二游」相同。
  //   因此当队友已经领先（我压过去也拿不到更好的名次收益）时，用炸弹抢这一手是纯浪费。
  if (Array.isArray(playCards) && playCards.length === myHand && myHand > 0) {
    const isBombFinish = myHand >= 4;
    // 队友当前是最大牌且手牌不多 → 让他走，我保住炸弹
    if (isBombFinish && partnerHand <= myHand) return { pass: true, reason: '留炸弹，让队友走' };
    return { pass: false };
  }

  // P1 绝不炸队友（例外：对手已到「走牌警戒线」，宁可炸队友也不能放对手走）
  if (playsBomb) {
    const opps1 = [(seat + 1) % 4, (seat + 3) % 4];
    const oppMin1 = Math.min(...opps1.map((s) => (game.hands[s] || []).length));
    if (oppMin1 <= 2) return { pass: false };   // 对手 1~2 张：必须拦
    return { pass: true, reason: '不炸队友' };
  }

  // P2 队友安全：对手最少手牌 >= 队友手牌 → 队友目前最大没人能压，让
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const oppMin = Math.min(...opps.map((s) => (game.hands[s] || []).length));
  if (oppMin <= 2) return { pass: false };      // 对手 1~2 张：任何时候都要压
  if (oppMin >= partnerHand) {
    return { pass: true, reason: '队友领先且安全' };
  }

  // P3 队友快走完
  if (partnerHand <= 5) {
    return { pass: true, reason: '队友快走完' };
  }

  return { pass: false };
}

export { TYPE_HARDNESS, BOMB_TYPES, isBombType };
