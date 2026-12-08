// IS-MCTS（信息集蒙特卡洛搜索）：世界采样 + 贪心 rollout + 平均收益
//
// 与完美信息搜索的区别：
//   掼蛋是对手手牌未知的不完美信息博弈。任何「假设我知道对手的牌并替他做最优应对」
//   的搜索都会越搜越错。这里改为：
//     1) 按已知信息采样 N 个「可能的真实世界」（对手手牌随机分配）
//     2) 每个世界里做一次简单 rollout，统计候选动作的平均收益
//     3) 按平均收益选动作 —— 即「平均模型」，对手行为用简单策略近似
//
// 设计约束：
//   · rollout 越简单越好，靠多次采样平均抵消随机性，而不是靠深度推理
//   · 单步有时间上限，超时用已有采样结果，不阻塞对局
//   · 收益信号用「我离走完还差几手」（estimateHands），而非「这手牌大不大」

import { enumeratePlays, estimateHands, decide as heuristicDecide, decideWithCfg, setRng, shouldYieldToPartner, CFG as AI_CFG } from './ai.js';
import { buildDeck } from './rules.js';
import { powerOf } from './evaluation.js';
import { play as gamePlay, PHASE } from './game.js';
import { loadValueModel, predictValue, recordFromGame } from './value_net.js';

// 赢面预测器：模块顶层只加载一次。模型不存在时 VALUE_MODEL = null，
// rollout 自动回退到原来的「打满 80 步 + payoff」路径（优雅降级）。
const VALUE_MODEL = loadValueModel('data/value_model.json');
export const HAS_VALUE_MODEL = !!VALUE_MODEL;
// 混合权重：未分胜负 value 为主 0.6 / 原收益 0.4；12 步内打完以真实名次为主 0.2/0.8
const VALUE_W_UNFINISHED = 0.6;
const VALUE_W_FINISHED = 0.2;

const BOMB = new Set(['bomb', 'four_kings', 'straight_flush']);

/**
 * L1-4：取「该档的候选种子配置」—— 复制档位 CFG，并强制关掉 mcts。
 * 为什么必须关：候选种子走的是启发式打分，若把 mcts:true 原样带进去，
 * ai.js 会再进 MCTS 分支 → decideMCTS → 候选种子 → … 无限递归（实测栈溢出）。
 * 这样 tier4/5 能吃到本档的 noise/thrift/bombFloor/tieEps，但不再自搜。
 */
export function seedCfgFor(tier) {
  const t = Math.max(1, Math.min(5, Math.floor(Number(tier) || 3)));
  return { ...(AI_CFG[t] || AI_CFG[3]), mcts: false, mctsWorlds: 0, mctsBudget: 0 };
}
// 候选种子专用入口：以显式 cfg 打分，并**在本地重放风格覆盖**。
// 注意：decideWithCfg 收到的是已解析 cfg，不会再走 effectiveCfg，
// 所以这里必须自己应用覆盖集，否则风格会在种子路径上被静默丢弃（L1-2 的效果回退）。
// 规则与 ai.js effectiveCfg 保持一致：只接受 CFG 里真实存在的键，原值替换，并做 blockAt→bombGuard 联动。
const SEED_KNOB_KEYS = ['bombFloor', 'blockAt', 'teamplay', 'thrift', 'noise'];
function heuristicDecideWithCfg(game, seat, cfg, styleKnobs) {
  const merged = { ...cfg };
  if (styleKnobs && typeof styleKnobs === 'object') {
    for (const k of SEED_KNOB_KEYS) {
      if (Object.prototype.hasOwnProperty.call(styleKnobs, k)) merged[k] = styleKnobs[k];
    }
    if (merged.blockAt > 0) merged.bombGuard = true;
  }
  return decideWithCfg(game, seat, merged, null, 3);
}
let DECK_CACHE = null;
function fullDeck() {
  if (!DECK_CACHE) DECK_CACHE = buildDeck();
  return DECK_CACHE;
}

// ── 第一步：世界采样 ─────────────────────────────────────────
/**
 * 收集本局「已确定不在任何人手上」的牌：已打出的 + 已走完者打出的
 */
export function playedCardIds(game) {
  const gone = new Set();
  for (const h of game.history || []) {
    if (h && h.action === 'play' && Array.isArray(h.cards)) {
      for (const c of h.cards) gone.add(c.id);
    }
  }
  return gone;
}

/**
 * 未知牌池 = 全副 108 张 − 我的手牌 − 已出的牌
 * （进贡换牌已在 history 里以 tribute/return 记录，其牌本就在两家手牌之间流动，
 *   不在「已出牌」集合里，因此仍属于未知池的一部分——这是正确的：
 *   我不知道对手手里具体哪几张是贡来的。）
 */
export function unknownPool(game, seat) {
  const gone = playedCardIds(game);
  const mine = new Set((game.hands[seat] || []).map((c) => c.id));
  return fullDeck().filter((c) => !gone.has(c.id) && !mine.has(c.id));
}

/**
 * 采样一个「世界」：把未知池随机分给除我之外的其它座位，各按剩余张数取牌
 * @returns {{hands: Object<number, Array>, sizes: Object<number, number>}}
 */
export function sampleWorld(game, seat, rng, opts = {}) {
  // 信念采样：调用方传入 beliefWorld（belief.js 提供）时，从粒子库里抽一个世界，
  // 而不是均匀随机分牌。这是 guandan-rl 报告 §1 的原意——
  // 让搜索在「符合已观测行为的对手手牌」上展开，而不是在完全无知的空间里平均。
  // 失败/降级（粒子耗尽、信念不可用）一律回退到下面的均匀采样。
  // 2026-12-03 恢复：云上版一直带此接收端，本机 v4-payoff 回退时丢失，
  // 导致 ai.js 传入的 opts.beliefWorld 静默失效（残局信念采样名存实亡）。
  if (opts.beliefWorld) {
    const w = opts.beliefWorld(rng);
    if (w) return w;
  }
  const pool = unknownPool(game, seat).slice();
  // Fisher-Yates
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
  }
  const hands = {};
  const sizes = {};
  let idx = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) continue;
    const need = (game.hands[s] || []).length;
    sizes[s] = need;
    hands[s] = pool.slice(idx, idx + need);
    idx += need;
  }
  return { hands, sizes };
}

/**
 * 采样 N 个世界
 */
export function sampleWorlds(game, seat, n, rng) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(sampleWorld(game, seat, rng));
  return out;
}

/**
 * 校验一个采样世界是否自洽（单测用）：
 *   · 每个对手分到的张数 == 其当前手牌张数
 *   · 世界内无重复牌
 *   · 世界内的牌互不重叠，且都不在我的手牌或已出牌里
 */
export function validateWorld(game, seat, world) {
  const problems = [];
  const seen = new Set();
  const gone = playedCardIds(game);
  const mine = new Set((game.hands[seat] || []).map((c) => c.id));

  for (const [sStr, cards] of Object.entries(world.hands)) {
    const s = Number(sStr);
    const expect = (game.hands[s] || []).length;
    if (cards.length !== expect) {
      problems.push(`座位${s} 张数不符: 采样${cards.length} vs 实际${expect}`);
    }
    for (const c of cards) {
      if (seen.has(c.id)) problems.push(`重复牌 ${c.id}`);
      seen.add(c.id);
      if (mine.has(c.id)) problems.push(`采样到了我自己的牌 ${c.id}`);
      if (gone.has(c.id)) problems.push(`采样到了已出的牌 ${c.id}`);
    }
  }
  return problems;
}

// 可复现随机数
// L0 时钟修复：时间预算默认关闭 → 确定性；显式设 GD_MCTS_TIME_BUDGET=1 才回退旧行为。
// 按每次调用读 env，便于线上临时开启而不重启（不改变任何默认行为）。
function resolveBudgetMs(v) {
  if (process.env.GD_MCTS_TIME_BUDGET === '1') return v ?? Infinity; // 生产兜底（旧行为）
  return Infinity;                                                   // 默认：固定世界数，可复现
}

export function makeRng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}


// ── 快速跟牌：rollout 专用，避免每步全量枚举 ──────────────────
// enumeratePlays 每次 0.22ms，rollout 60 步就要 13ms；这里只找「最便宜能压的一手」，
// 用按点数分组的直接构造，成本低一个数量级。
function fastFollow(hand, level, prevInfo) {
  if (!prevInfo) return null;
  // 只处理最常见的四种同型跟牌：单、对、三、顺子（张数由 prev 决定）
  const need = prevInfo.type === 'single' ? 1
    : prevInfo.type === 'pair' ? 2
    : prevInfo.type === 'triple' ? 3
    : 0;
  if (!need) return null;               // 其它牌型退回全量枚举

  const groups = new Map();
  for (const c of hand) {
    if (isWildCard(c, level)) continue;
    const k = c.isJoker ? `J${c.rank}` : c.rank;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  let best = null, bestP = Infinity;
  for (const [, arr] of groups) {
    if (arr.length < need) continue;
    const p = cardPower(arr[0], level);
    if (p <= prevInfo.power) continue;
    if (p < bestP) { bestP = p; best = arr.slice(0, need); }
  }
  return best;
}

function isWildCard(c, level) {
  return !c.isJoker && c.suit === '♥' && c.rank === level;
}

// ── 第二步：贪心 rollout + 收益函数 ─────────────────────────────

/**
 * 从真实 game 复制一个可独立推进的局面，并把采样到的对手手牌装进去
 */
export function forkWorld(game, seat, world) {
  return {
    level: game.level,
    hands: game.hands.map((h, i) => (i === seat ? h.slice() : (world.hands[i] || h || []).slice())),
    discard: (game.discard || []).slice(),
    lastPlay: game.lastPlay ? { seat: game.lastPlay.seat, cards: game.lastPlay.cards.slice(), info: game.lastPlay.info } : null,
    lastPlaySeat: game.lastPlaySeat,
    passCount: game.passCount || 0,
    currentSeat: game.currentSeat,
    finished: (game.finished || []).slice(),
    finishRank: { ...(game.finishRank || {}) },
    // 带上原局历史：value 预测器要用 played 算「出牌进度」特征，
    // 清空会让该特征恒为 0（训练数据均值 0.753），导致预测严重失准。
    // 这里只传引用，rollout 内 gamePlay 会 push 新记录，成本可忽略。
    history: (game.history || []).slice(),
    seatPlays: {},
    responders: new Set(),
    phase: PHASE.PLAYING,
    players: game.players,
    seed: game.seed,
    startedAt: game.startedAt,
  };
}

/**
 * 简单策略：给一个局面和座位，返回它这一手怎么出
 * 目标不是最强，而是「像正常人」且极快：
 *   · 能一手走完 → 走完
 *   · 对手快走完 → 用最便宜能压的
 *   · 领出 → 优先张数多、牌力低的组合
 *   · 平时跟牌 → 最便宜的普通牌；没有就过
 */
// rollout 里用哪种策略模拟对手：
//   'heuristic' = 直接用 tier3 启发式（已验证强于原贪心，MCTS 的强度上限随之抬到 tier3 之上）
//   'greedy'    = 原来的快速贪心（快，但弱）
// MCTS 的强度上限 = 这个策略的强度，所以默认用启发式。
// rollout 用的模拟策略。固定为 tier2：
//   · tier3 单步 30ms（decomp 要为 48 个候选各算一次 estimateHands），rollout 里跑不动
//   · greedy 太弱（只会在小对子/三张里挑），模拟出来的对手不像人
//   · tier2 单步 0.35ms，且带 teamplay/bombGuard，是「够强又够快」的折中
const ROLLOUT_POLICY = 'tier2';


// 领出时挑「一次甩最多张」的一手：让顺子/连对/钢板参与竞争。
// 用张数代替 estimateHands（后者 2.4ms/次，rollout 里付不起）。
function pickFastestLead(g, seat) {
  const hand = g.hands[seat] || [];
  if (!hand.length) return null;
  const opts = enumeratePlays(hand, g.level, null);
  if (!opts.length) return null;
  let best = null, bestLen = 0;
  for (const o of opts) {
    if (BOMB.has(o.info.type) && opts.length > 1) continue;
    // 同张数时优先牌力低的（把大牌留到后面）
    if (o.cards.length > bestLen) { bestLen = o.cards.length; best = o.cards; }
  }
  return best;
}

export function greedyMove(g, seat) {
  if (ROLLOUT_POLICY === 'tier2' || ROLLOUT_POLICY === 'tier3') {
    // tier3 单步 30ms（decomp 要为 48 个候选各算一次 estimateHands），rollout 里太贵；
    // tier2 单步 0.35ms 且带 teamplay/bombGuard，是「够强又够快」的折中。
    const mv = heuristicDecide(g, seat, ROLLOUT_POLICY === 'tier3' ? 3 : 2);
    if (!mv || mv.action === 'pass') return { action: 'pass' };
    // 方向 B：tier2 领出时只在小对子/三张里挑，会漏掉「一次甩 5~6 张」的机会。
    // 在它决定领出时，用全量候选里「出完剩手数最少」的那手替换。
    if (!g.lastPlay || g.lastPlaySeat === seat) {
      const better = pickFastestLead(g, seat);
      if (better) return { action: 'play', cards: better };
    }
    if (mv.cards) return { action: 'play', cards: mv.cards };
    return { action: 'pass' };
  }
  return cheapMove(g, seat);
}

// 原来的快速贪心（保留为兜底 / 对照）
export function cheapMove(g, seat) {
  const hand = g.hands[seat] || [];
  if (!hand.length) return { action: 'pass' };
  const prev = g.lastPlay ? g.lastPlay.info : null;
  // 快路径：常见同型跟牌直接构造，省掉全量枚举
  if (prev) {
    const quick = fastFollow(hand, g.level, prev);
    if (quick) {
      const partner = (seat + 2) % 4;
      const oppLeft = Math.min(
        (g.hands[(seat + 1) % 4] || []).length,
        (g.hands[(seat + 3) % 4] || []).length
      );
      const prevSeat = g.lastPlaySeat;
      if (prevSeat === partner) {
        const y = shouldYieldToPartner(g, seat, quick);
        if (y.pass) return { action: 'pass' };
      }
      void oppLeft;
      return { action: 'play', cards: quick };
    }
    if (prev.type === 'single' || prev.type === 'pair' || prev.type === 'triple') {
      return { action: 'pass' };      // 快路径确认压不住
    }
  } else {
    // 领出：多牌齐出分支（GD_ROLLOUT_MULTI=1 开启；默认 0 走原行为）
    // 背景：原 cheapMove 领出只按点数分组挑小对子/三张，漏掉顺子/连对/钢板等 4+ 张组合。
    // 新分支复用 enumeratePlays(hand, g.level, null)，挑「张数最多、同张数时牌力最低」的合法组合。
    // 枚举已由 rules.js 保证零非法动作，不碰 fastFollow/payoff/worlds/budget。
    // 与 ai_mcts.js:594 的 GD_BOMB_TIMING 写法同口径。
    const ROLLOUT_MULTI = process.env.GD_ROLLOUT_MULTI === '1';
    if (ROLLOUT_MULTI) {
      const leadOpts = enumeratePlays(hand, g.level, null);
      let bestCards = null, bestLen = 0, bestPow = Infinity;
      for (const o of leadOpts) {
        if (BOMB.has(o.info.type) && leadOpts.length > 1) continue;  // 模拟里不轻易炸
        const len = o.cards.length;
        const pow = o.cards.reduce((s, c) => s + cardPower(c, g.level), 0);
        if (len > bestLen || (len === bestLen && pow < bestPow)) {
          bestLen = len; bestPow = pow; bestCards = o.cards;
        }
      }
      if (bestCards && bestLen >= 2) return { action: 'play', cards: bestCards };
    }
    // 原行为（GD_ROLLOUT_MULTI=0 或新分支未找到 ≥2 张组合时兜底）
    const groupsL = new Map();
    for (const c of hand) {
      if (isWildCard(c, g.level)) continue;
      const k = c.isJoker ? `J${c.rank}` : c.rank;
      if (!groupsL.has(k)) groupsL.set(k, []);
      groupsL.get(k).push(c);
    }
    let bestGrp = null, bestLen = 0, bestPow = Infinity;
    for (const [, arr] of groupsL) {
      const len = Math.min(arr.length, 4);
      if (len < 2) continue;
      const p = cardPower(arr[0], g.level);
      if (len > bestLen || (len === bestLen && p < bestPow)) {
        bestLen = len; bestPow = p; bestGrp = arr.slice(0, len);
      }
    }
    if (bestGrp) return { action: 'play', cards: bestGrp };
    const singlesL = hand.filter((c) => !isWildCard(c, g.level));
    const poolL = singlesL.length ? singlesL : hand;
    const cL = poolL.slice().sort((a, b) => cardPower(a, g.level) - cardPower(b, g.level))[0];
    return { action: 'play', cards: [cL] };
  }
  const opts = enumeratePlays(hand, g.level, prev);
  if (!opts.length) return { action: 'pass' };

  const fin = opts.find((o) => o.cards.length === hand.length);
  if (fin) return { action: 'play', cards: fin.cards };

  const sumP = (cards) => cards.reduce((a, c) => a + cardPower(c, g.level), 0);
  const partner = (seat + 2) % 4;
  const oppLeft = Math.min(
    (g.hands[(seat + 1) % 4] || []).length,
    (g.hands[(seat + 3) % 4] || []).length
  );
  const plain = opts.filter((o) => !BOMB.has(o.info.type));
  const pool = plain.length ? plain : opts;

  if (prev) {
    const prevSeat = g.lastPlaySeat;
    // 队友让权：统一判定（绝不炸队友 / 队友安全 / 快走完）
    if (prevSeat === partner) {
      // 传入首选候选的牌型，才能识别「会不会用炸弹压队友」
      const probe = pool.slice().sort((a, b) => sumP(a.cards) - sumP(b.cards))[0];
      const y = shouldYieldToPartner(g, seat, probe ? probe.cards : null);
      if (y.pass) return { action: 'pass' };
    }
    // 对手快走完 → 不惜代价压
    if (oppLeft <= 3) {
      const c = pool.slice().sort((a, b) => sumP(a.cards) - sumP(b.cards))[0];
      return { action: 'play', cards: c.cards };
    }
    // 平时：便宜跟，别炸
    if (plain.length) {
      const c = plain.slice().sort((a, b) => sumP(a.cards) - sumP(b.cards))[0];
      return { action: 'play', cards: c.cards };
    }
    return { action: 'pass' };
  }
  // 领出（方向 B）：用全量候选，挑「出完剩手数最少」的那手 —— 顺子/连对/钢板都参与。
  // 只在小对子/三张里挑会漏掉「一次甩 5~6 张」的机会，是 rollout 质量的主要缺口。
  const leadOpts = enumeratePlays(hand, g.level, null);
  let bestCards = null, bestAfter = Infinity, bestLen = 0;
  for (const o of leadOpts) {
    // 炸弹留到后面（模拟里不轻易炸）
    if (BOMB.has(o.info.type) && leadOpts.length > 1) continue;
    const ids = new Set(o.cards.map((c) => c.id));
    const rest = hand.filter((c) => !ids.has(c.id));
    const after = estimateHands(rest, g.level);
    if (after < bestAfter || (after === bestAfter && o.cards.length > bestLen)) {
      bestAfter = after; bestLen = o.cards.length; bestCards = o.cards;
    }
  }
  if (bestCards) return { action: 'play', cards: bestCards };
  const bestGrp = (() => {
    const groups2 = new Map();
    for (const c of hand) {
      if (isWildCard(c, g.level)) continue;
      const k = c.isJoker ? `J${c.rank}` : c.rank;
      if (!groups2.has(k)) groups2.set(k, []);
      groups2.get(k).push(c);
    }
    for (const [, arr] of groups2) if (arr.length >= 2) return arr.slice(0, Math.min(arr.length, 4));
    return null;
  })();
  if (bestGrp) return { action: 'play', cards: bestGrp };
  // 没有对子以上：出最小的单张
  const singles = hand.filter((c) => !isWildCard(c, g.level));
  const pool3 = singles.length ? singles : hand;
  const c = pool3.slice().sort((a, b) => cardPower(a, g.level) - cardPower(b, g.level))[0];
  return { action: 'play', cards: [c] };
}

/**
 * 收益函数：我这方离走完还差几手（越小越好）
 * 用 estimateHands 的手数作为唯一信号 —— 这正是「这一手之后我离走完还差几手」。
 * 附加项：队友剩余手数也算进来（掼蛋是两人的游戏）。
 */
export function payoff(g, seat) {
  const partner = (seat + 2) % 4;
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const fr = g.finishRank || {};

  // 主信号：终局谁走完。掼蛋胜负只认名次，不认「手数」。
  const myRank = fr[seat];
  const parRank = fr[partner];
  const oppBest = Math.min(...opps.map((s) => fr[s] || 9));

  if (myRank || parRank) {
    const best = Math.min(myRank || 9, parRank || 9);
    if (best === 1) return 100;            // 我方一游 = 赢
    if (best < oppBest) return 60 - best * 5;
    return -60 + best * 5;
  }
  if (oppBest < 9) return -100;            // 对方走完而我没走完 = 输

  // 未分胜负：用「离走完还差几手」而非「手牌张数」评估竞速。
  // 修复两个 bug：
  //   1) 旧式 (theirs - mine) 在队友快走完时为负 → 惩罚队友头游，而掼蛋队友头游就是我方赢；
  //      改为 +己方领先的手数差（对方手数 - 我方手数），队友领先同样计正。
  //   2) 手牌张数 ≠ 走完手数（10 张顺子 2 手，10 张散牌 10 手），用 estimateHands 代理。
  const mineHands = estimateHands(g.hands[seat] || [], g.level);
  const partnerHands = estimateHands(g.hands[partner] || [], g.level);
  const oppHands = Math.min(...opps.map((s) => estimateHands(g.hands[s] || [], g.level)));
  // 我方最快走完的手数（自己或队友）vs 对方最快：越小越好
  const myBest = Math.min(mineHands, partnerHands);
  return (oppHands - myBest) * 0.25;
}

/**
 * 在给定世界里从当前局面跑到结束（或步数上限），返回最终收益
 */
export function rollout(g, seat, maxSteps = 80) {
  // 有模型：走短 rollout（默认 12 步），到步数上限仍未分胜负就用预测器估值收尾。
  // 无模型：保持原行为，打满步数后走 payoff。
  const stepsCap = VALUE_MODEL ? Math.min(maxSteps, 8) : maxSteps;
  let steps = 0;
  let finishedEarly = false;
  while (g.phase === PHASE.PLAYING && steps < stepsCap) {
    const s = g.currentSeat;
    const mv = greedyMove(g, s);
    let res = gamePlay(g, s, mv.action === 'pass' ? null : mv.cards, mv.action);
    if (!res.ok) {
      const opts = enumeratePlays(g.hands[s] || [], g.level, g.lastPlay ? g.lastPlay.info : null);
      res = opts.length
        ? gamePlay(g, s, opts[0].cards, 'play')
        : gamePlay(g, s, null, 'pass');
      if (!res.ok) break;
    }
    steps++;
    if (res.finished || Object.keys(g.finishRank || {}).length > 0) {
      finishedEarly = true;
      break;
    }
  }

  const terminal = payoff(g, seat);
  if (!VALUE_MODEL) return terminal;

  // 预测器估值：value ∈ [0,1] 映射到 payoff 量纲 [-100,100]
  const value = (predictValue(VALUE_MODEL, recordFromGame(g, seat)) - 0.5) * 200;
  // 12 步内真打完 → 真实名次为主；否则以预测器估值为主
  const w = finishedEarly ? VALUE_W_FINISHED : VALUE_W_UNFINISHED;
  return w * value + (1 - w) * terminal;
}

function cardPower(c, level) {
  // L0 唯一牌力出口（铁律 12）：原内联 17/16/15 口径逐字等价（224 例验证）
  return powerOf(c.rank, level);
}

// ── 第三步：IS-MCTS 主体 ─────────────────────────────────────

/**
 * 对每个候选动作，在多个采样世界里做 rollout，返回平均收益
 *
 * @param {object} game 真实局面
 * @param {number} seat 我的座位
 * @param {Array} cands 候选动作（enumeratePlays 的输出）
 * @param {{worlds:number, maxSteps:number, budgetMs:number, seed:number}} opts
 * @returns {Array} 每个候选附带 { mctsScore, mctsN }
 */
export function mctsRank(game, seat, cands, opts = {}) {
  const nWorlds = opts.worlds ?? 50;
  const maxSteps = opts.maxSteps ?? 80;
  // 【L0 时钟修复 2026-12-06】时间预算 = 机器负载输入，同 seed 结果会随机器忙闲漂移。
  // 默认关闭（Infinity = 固定世界数）→ 完全可复现；需回退旧行为时显式设置
  // GD_MCTS_TIME_BUDGET=1（任何进程都生效，线上兜底用；离线工具/自检/对打台勿设）。
  const budgetMs = resolveBudgetMs(opts.timeBudgetMs);
  const deadline = Date.now() + budgetMs;
  const rng = makeRng(opts.seed ?? 20261130);

  const result = cands.map((c) => ({ ...c, mctsScore: 0, mctsN: 0 }));
  let used = 0;

  for (let k = 0; k < nWorlds; k++) {
    if (budgetMs !== Infinity && Date.now() > deadline) break;
    const world = sampleWorld(game, seat, rng, opts);
    used++;
    for (const c of result) {
      if (budgetMs !== Infinity && Date.now() > deadline) break;
      const g = forkWorld(game, seat, world);
      // 我先出这个候选
      const r = gamePlay(g, seat, c.cards, 'play');
      if (!r.ok) { c.mctsScore += -1000; c.mctsN++; continue; }
      let sc;
      if (r.finished) {
        sc = 100;                                   // 一手走完 = 最好
      } else {
        sc = rollout(g, seat, maxSteps);            // 继续 rollout
      }
      c.mctsScore += sc;
      c.mctsN++;
    }
  }

  for (const c of result) c.mctsScore = c.mctsN ? c.mctsScore / c.mctsN : -1000;
  result.worldsUsed = used;
  return result;
}

/**
 * 顶层决策：在 MCTS 之上保留必须的硬规则
 * @returns {{action:'play'|'pass', cards?:Array, source:string}}
 */
export function decideMCTS(game, seat, opts = {}) {
  const hand = game.hands[seat] || [];
  if (!hand.length) return { action: 'pass', source: 'empty' };
  const prev = game.lastPlay ? game.lastPlay.info : null;
  const opts2 = enumeratePlays(hand, game.level, prev);
  if (!opts2.length) return { action: 'pass', source: 'no-move' };

  const partner = (seat + 2) % 4;
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const oppMin = Math.min(...opps.map((s) => (game.hands[s] || []).length));

  // 硬规则 1：一手能走完 → 直接出
  const fin = opts2.find((o) => o.cards.length === hand.length);
  if (fin) return { action: 'play', cards: fin.cards, source: 'finish' };

  // 硬规则 2（提前）：队友让权 —— 必须在「对手快走完必压」之前判定，
  // 否则对手剩 ≤3 张时会为了压对手而炸掉队友的牌（实测 14 次/40 局）。
  if (prev && game.lastPlaySeat === partner) {
    const y = shouldYieldToPartner(game, seat);
    if (y.pass) return { action: 'pass', source: 'let-partner', reason: y.reason };
  }

  // 硬规则 3：对手剩 ≤3 张且能压 → 必压（选最便宜的能压牌）
  if (prev && oppMin <= 3) {
    const plain = opts2.filter((o) => !BOMB.has(o.info.type));
    const pool = plain.length ? plain : opts2;
    const sumP = (cards) => cards.reduce((a, c) => a + cardPower(c, game.level), 0);
    const c = pool.slice().sort((a, b) => sumP(a.cards) - sumP(b.cards))[0];
    return { action: 'play', cards: c.cards, source: 'block' };
  }

  // 候选来源（第一步）：MCTS 不做「从零选动作」，而是「验证启发式推荐」。
  //   · 先用 tier3 启发式拿它的首选动作 —— 它覆盖全、经验老到
  //   · 再从全量候选里补几个「张数最多」的，防止启发式漏掉大牌型机会
  //   · MCTS 只在这 3~5 个候选里做平均收益验证
  // 注意：decide(·, 3) 不会进 MCTS 分支，无递归风险。
  const cands = [];
  const seen = new Set();
  // ── 炸弹时机（P3 tempo）────────────────────────────────────────────
  // 背景：ai.js 的启发式本有一套炸弹纪律（基础扣分 100、必须拦 +230、收口 +110、
  // 领出且牌多再扣 120、bombFloor 门槛）。但 tier4/5 走 MCTS，不经过那段打分，
  // 纪律就丢了 —— 实测 88 次出炸弹中 86% 发生在手牌 >12 张时。
  //
  // 这里把同一套判据移植进 MCTS 的候选筛选，口径与 ai.js 对齐：
  //   拦（对手 ≤3 张）     → 允许
  //   收口（我 ≤6 张）     → 允许
  //   队友牌面             → 允许（由 shouldYieldToPartner 处理，不在这里拦）
  //   其余（牌还多、局面平）→ 早炸，剔除
  // GD_BOMB_TIMING=0 可关闭（消融对照用）。
  const BOMB_TIMING = process.env.GD_BOMB_TIMING === '1';  // 实测负收益（同档碰撞 45.4%/240局），默认关闭保留研究
  const isBombCards = (list) => {
    if (!Array.isArray(list) || list.length < 4) return false;
    const t = list.info && list.info.type;
    if (t) return BOMB.has(t);
    // 无 info 时按「同点数 ≥4 张」判断；不能用张数，顺子/连对/钢板都会超 4 张
    const real = list.filter((c) => !(c.suit === '♥' && String(c.rank) === String(game.level)));
    return real.length >= 4 && new Set(real.map((c) => String(c.rank))).size === 1;
  };
  const bombBadTiming = (cards) => {
    if (!BOMB_TIMING || !isBombCards(cards)) return false;
    const myHand = (game.hands[seat] || []).length;
    const oppsB = [(seat + 1) % 4, (seat + 3) % 4];
    const oppMinB = Math.min(...oppsB.map((s) => (game.hands[s] || []).length));
    if (oppMinB <= 3) return false;    // 必须拦
    if (myHand <= 6) return false;     // 炸弹收口
    return true;                       // 早炸
  };
  const pushCand = (o) => {
    if (!o || !o.cards) return;
    if (bombBadTiming(o.cards) && !o.__force) return;   // 早炸票不入选
    const key = o.cards.map((c) => c.id).sort().join(',');
    if (seen.has(key)) return;
    seen.add(key);
    cands.push(o);
  };

  // L1-2：候选启发式用本次决策的 styleKnobs（若调用方传入），让风格真的影响
  // tier4/5 的 MCTS 候选集；rollout 内部策略仍固定 tier2，不接风格（中立世界）。
  // L1-4：候选种子改用**本次调用的真实档位**（opts.brainTier，由 ai.js 传入），
  //   原先硬编码 3，等于 tier4/5 的候选启发式永远按 tier3 的 CFG 打分，
  //   档位自己的 noise/thrift/bombFloor/tieEps 被丢弃 —— 与「智力档决定怎么想」相悖。
  //
  // ⚠️ 两个必守的边界（本会话实测踩到）：
  //   1. **绝不能直接把 tier4/5 传给 heuristicDecide**：那等于让候选种子再进一次 MCTS 分支
  //      （CFG[4/5].mcts === true），decide → decideMCTS → decide … 无限递归直到栈溢出。
  //      tier3 之所以"碰巧安全"，正因为它 mcts:false。
  //   2. **剥离 MCTS 后取该档的值**：用 seedCfgFor(tier) 复制该档 CFG 并把 mcts 关掉，
  //      让候选种子吃到本档的 noise/thrift/bombFloor/tieEps，但不再自搜。
  //   未传 brainTier 时兜底 3 = 旧行为，旧调用方零行为变化。
  const brainTier = opts.brainTier ?? 3;
  const seedCfg = opts.seedCfg || null;
  const heur = seedCfg
    ? heuristicDecideWithCfg(game, seat, seedCfg, opts.styleKnobs)
    : heuristicDecide(game, seat, brainTier, opts.styleKnobs);
  if (heur && heur.cards) {
    const ids = new Set(heur.cards.map((c) => c.id));
    const match = opts2.find((o) => o.cards.length === heur.cards.length
      && o.cards.every((c) => ids.has(c.id)));
    if (match) pushCand(match);
    else pushCand({ cards: heur.cards, info: { type: 'heuristic', power: 0 } });
  }

  const sumP0 = (cards) => cards.reduce((a, c) => a + cardPower(c, game.level), 0);
  const byCount = opts2.slice().sort((a, b) => {
    const ab = BOMB.has(a.info.type) ? 1 : 0;
    const bb = BOMB.has(b.info.type) ? 1 : 0;
    if (ab !== bb) return ab - bb;
    if (b.cards.length !== a.cards.length) return b.cards.length - a.cards.length;
    return sumP0(a.cards) - sumP0(b.cards);
  });
  for (const o of byCount) {
    if (cands.length >= (opts.topK ?? 5)) break;
    pushCand(o);
  }
  // 兜底：若「炸弹时机」把候选全过滤掉了（手上只剩炸弹能压），必须放行，
  // 否则候选为空会导致后续 ranked[0] 崩溃。
  if (!cands.length) {
    for (const o of opts2) {
      if (o && o.cards) { pushCand({ ...o, __force: true }); break; }
    }
  }
  const presorted = cands;

  // 极端兜底：仍无候选 → 只能过牌
  if (!presorted.length) return { action: 'pass', source: 'no-cand' };

  if (!prev) {
    const ranked = mctsRank(game, seat, presorted, opts);
    ranked.sort((a, b) => b.mctsScore - a.mctsScore);
    return { action: 'play', cards: ranked[0].cards, source: 'mcts-lead' };
  }

  // 跟牌：把「过」也作为候选一起评估
  const ranked = mctsRank(game, seat, presorted, opts);
  ranked.sort((a, b) => b.mctsScore - a.mctsScore);
  const passed = evalPass(game, seat, opts);
  if (passed.score > ranked[0].mctsScore) {
    return { action: 'pass', source: 'mcts-pass' };
  }
  return { action: 'play', cards: ranked[0].cards, source: 'mcts-play' };
}

/**
 * 评估「过牌」的收益：在同样的采样世界里，我过牌后继续 rollout
 */
function evalPass(game, seat, opts = {}) {
  const nWorlds = opts.worlds ?? 50;
  const maxSteps = opts.maxSteps ?? 80;
  const budgetMs = resolveBudgetMs(opts.timeBudgetMs);
  const deadline = Date.now() + budgetMs;
  const rng = makeRng((opts.seed ?? 20261130) ^ 0x9e3779b9);
  let sum = 0, n = 0;
  for (let k = 0; k < nWorlds; k++) {
    if (budgetMs !== Infinity && Date.now() > deadline) break;
    const world = sampleWorld(game, seat, rng, opts);
    const g = forkWorld(game, seat, world);
    const r = gamePlay(g, seat, null, 'pass');
    if (!r.ok) { sum += -1000; n++; continue; }
    sum += rollout(g, seat, maxSteps);
    n++;
  }
  return { score: n ? sum / n : -1000, n };
}
