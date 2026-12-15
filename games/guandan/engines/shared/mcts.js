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

import { enumeratePlays, estimateHands } from '../../foundation/enumeration.js';
import { buildDeck } from '../../rules.js';
import { powerOf } from '../../evaluation.js';
import { play as gamePlay, PHASE } from '../../game.js';
import { BELIEF_STATS, getBeliefNullRate } from '../../foundation/belief.js';
import { normalizeMctsProfile } from './mcts_profile_schema.js';
export { getBeliefNullRate };   // 透出给诊断/测试读取降级率
// 注：绝对估值网络（value model）路线已被 A/B 实测判死（67.5%→25%），
// 模型文件已 disabled；本模块不再保留任何 value 估值分支，rollout 始终走满步数 + payoff。

const BOMB = new Set(['bomb', 'four_kings', 'straight_flush']);

// ── 引擎性格 profile（方案 A · 2026-12-16）────────────────────────────
// mcts.js 只保留客观算法工具（采样 / 复制 / PRNG / rollout 骨架 / cardPower）。
// 「怎么想、怎么评价」的引擎性格由调用方通过 opts.profile 注入；下方默认表
// 逐项等于本轮上移前的写死值，故**不传 profile 时逐字节等价**（保护既有结论）。
// 各引擎在 v1/decision.js、v2/base.js 各持一份独立 profile 表，结构分离是为
// 将来各自独立调参铺路；本轮两端初值相同 = 默认行为不变。
export const DEFAULT_MCTS_PROFILE = Object.freeze({
  // ① 收益函数口径：终局名次映射 + 未分胜负手数差权重
  payoff: Object.freeze({
    rankFirst: 100,        // 我方一游
    rankSecond: 60,        // 我方名次优于对手时的基数
    rankStep: 5,           // 名次每退一位的扣分（60 - best*5 / -60 + best*5）
    rankLose: -60,         // 我方落后对手时的基数
    oppFinish: -100,       // 对方先走完而我方未走完
    handDiffWeight: 0.25,  // (对手手数 - 我方最快手数) × 该权重
  }),
  // ② 默认 rollout 策略档位（rollout 用哪档策略模拟对手）
  rolloutPolicy: 'tier2',
  // ③ 硬规则「对手剩 ≤N 必压」阈值
  blockOppLeftMax: 3,
  // ④ 候选 topK 默认值（启发式种子 + 张数补位的上限）
  topK: 5,
});

// ── 机制默认常量表（P0 ·「机制非性格」）────────────────────────────────
// 与上面的 DEFAULT_MCTS_PROFILE 严格区分：profile 是「怎么想/怎么评价」的引擎
// 性格（可注入、可调）；下表是搜索机制的固定口径（世界数/步数/种子/非法候选
// 惩罚），不属于性格、不对外注入。逐项等于原先散落的写死字面值 → 替换后
// 逐字节等价。
const MECH_DEFAULTS = Object.freeze({
  worlds: 50,        // 采样世界数（mctsRank / evalPass 的 ??50）
  maxSteps: 40,      // rollout 步数上限（mctsRank / evalPass 的 ??40；rollout 签名默认也统一为此值）
  seed: 20261130,    // 默认 PRNG 种子（??20261130）
  illegalScore: -1000, // 非法候选/无法评估时的收益惩罚（-1000）
});

// 把调用方传入的 profile 与默认表逐段合并；只接受已知键，缺省项落回
// 逐字节等价的默认口径。profile 不必完整（可只覆盖其中一段）。
function resolveProfile(profile) {
  // P0 schema 校验：合法 profile 原样使用（对 DEFAULT/v1/v2 为恒等变换 → 逐字节等价），
  // 非法字段（rolloutPolicy 非法串 / topK 非正整数 / payoff 非有限数 / block 负或非整数）
  // 单独回退默认。校验器定义在 mcts_profile_schema.js，默认表由本模块注入。
  return normalizeMctsProfile(profile, DEFAULT_MCTS_PROFILE);
}

// 注：原 seedCfgFor(tier) 从 decision_base 取 CFG，属能力层对引擎配置表的反向依赖；
// 调用引擎已在 opts.seedCfg 显式传入本档配置（v1 decision.js / v2 base.js），
// 该导出无外部消费者，已移除。决策配置归引擎层，能力层只消费注入值。
// 候选种子专用入口：以显式 cfg 打分，并**在本地重放风格覆盖**。
// 注意：decideWithCfg 收到的是已解析 cfg，不会再走 effectiveCfg，
// 所以这里必须自己应用覆盖集，否则风格会在种子路径上被静默丢弃（L1-2 的效果回退）。
// 规则与 ai.js effectiveCfg 保持一致：只接受 CFG 里真实存在的键，原值替换，并做 blockAt→bombGuard 联动。
const SEED_KNOB_KEYS = ['bombFloor', 'blockAt', 'teamplay', 'thrift', 'noise'];
function heuristicDecideWithCfg(game, seat, cfg, styleKnobs, policy) {
  const merged = { ...cfg };
  if (styleKnobs && typeof styleKnobs === 'object') {
    for (const k of SEED_KNOB_KEYS) {
      if (Object.prototype.hasOwnProperty.call(styleKnobs, k)) merged[k] = styleKnobs[k];
    }
    if (merged.blockAt > 0) merged.bombGuard = true;
  }
  return policy.decideWithCfg(game, seat, merged, null, 3);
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

// ── env knob 集中（P0 · 2026-12-16）──────────────────────────────────
// 四个 env 直读点（LEAD_TOPK / PASS_SAME_WORLD / TIME_BUDGET / FIXED_BUDGET）
// 统一从这里读取。默认参数 env = process.env → 与改动前逐字节等价；
// 调用方可传自定义 env 对象，便于单测直接验证解析口径（免子进程隔离）。
// 注意：解析逻辑逐字保留原读取点的口径，只把「从哪读」集中，不改任何判定。
function resolveEnvConfig(env = process.env) {
  const rawTopK = env.GD_MCTS_LEAD_TOPK;
  const nTopK = rawTopK ? Number(rawTopK) : 0;
  const leadTopK = Number.isInteger(nTopK) && nTopK > 0 ? nTopK : 0;
  return {
    leadTopK,
    passSameWorld: env.GD_MCTS_PASS_SAME_WORLD === '1',
    timeBudgetRaw: env.GD_MCTS_TIME_BUDGET,
    fixedBudget: env.GD_MCTS_FIXED_BUDGET === '1',
  };
}
// 单测/调试用导出：默认仍读 process.env，不改变任何生产路径。
export { resolveEnvConfig };

/**
 * 【性能 A】领出候选剪枝档位：每次调用动态读 env（治理 §11.1(c)）。
 * 默认 0 = 不剪枝（旧行为逐字节不变）；正整数 = 只评估「张数最多的前 N 个」候选。
 */
function resolveLeadTopK() {
  return resolveEnvConfig().leadTopK;
}

/**
 * 【P1-2 2026-12-16】「过 vs 出」同世界比较开关（默认 0）。
 *   0（默认）：evalPass 保留 ^ 0x9e3779b9 异或种子 → 与 mctsRank 在不同采样世界上
 *              比较收益（历史行为，逐字节等价，保护既有 400 对结论）。
 *   1        ：evalPass 直接复用 mctsRank 本轮已采样的同一批 worlds →
 *              「过」与「出」在同一批世界上算平均收益（消除采样噪声，可复现）。
 * 每次决策读 env（per-decision），供 mirror-seed A/B 按座位切值。
 */
function resolvePassSameWorld() {
  return resolveEnvConfig().passSameWorld;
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
    if (w) {
      return w;
    }
    // 可观测：信念采样降级为 null → 回退均匀采样必须被计数（不再静默）。
    BELIEF_STATS.fallbacks++;
  } else {
    // 无 beliefWorld 的正常路径不记降级（本来就用均匀采样，不是「回退」）。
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
// L0 时钟修复：时间预算默认关闭 → 确定性；显式设 GD_MCTS_TIME_BUDGET 才启用。
//   · 未设（默认）→ Infinity：固定世界数，完全可复现（测试/离线工具走此路径）。
//   · '1'         → 用调用方传入的 opts.timeBudgetMs（旧兜底行为，兼容历史用法）。
//   · 正整数毫秒  → 直接用该值作为单次 mctsRank/evalPass 的墙钟上限（生产止血用）。
// 每次调用都读 env，便于线上临时调整而不重启；默认路径逐字节不变。
// 【P1-B 声明】新增进程内覆盖值：仅供本机管理钩子在线调预算用。未设置覆盖时 resolveBudgetMs
// 的输出与改动前逐字节一致（只读 env）；覆盖值必须是严格正有限数，否则忽略。
let BUDGET_OVERRIDE_MS = null;
export function setBudgetOverrideMs(ms) {
  if (ms === null) { BUDGET_OVERRIDE_MS = null; return null; }
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return BUDGET_OVERRIDE_MS; // 非法值不改现状
  BUDGET_OVERRIDE_MS = n;
  return BUDGET_OVERRIDE_MS;
}
export function getBudgetOverrideMs() { return BUDGET_OVERRIDE_MS; }
function resolveBudgetMs(v) {
  const raw = resolveEnvConfig().timeBudgetRaw;
  // 在线覆盖优先：env 提供启动基线，管理钩子可在进程内临时调值而不重启；
  // 覆盖值清空（setBudgetOverrideMs(null)）后立即回到 env 基线。
  if (BUDGET_OVERRIDE_MS !== null) return BUDGET_OVERRIDE_MS;
  if (!raw) return Infinity;                                         // 默认：固定世界数，可复现
  if (raw === '1') return v ?? Infinity;                             // 旧兜底：用 opts 的 budget
  const ms = Number(raw);
  return Number.isFinite(ms) && ms > 0 ? ms : Infinity;              // 显式毫秒上限
}

/**
 * 【P1 2026-12-16】确定性预算修复开关（默认 0）。
 *   0（默认）：保留原 Date.now() 墙钟预算逻辑，逐字节等价（保护既有结论）。
 *   1        ：budgetMs 正数时改用「固定迭代计数」替代墙钟——把 budgetMs 按固定
 *              常数 MS_PER_EVAL 折算成 world×candidate 评估上限，按计数 break。
 *
 * MS_PER_EVAL = 单个 world×candidate 评估的典型开销（取 4ms，依据
 *   reports/mcts-time-budget-1212.md：单次 rollout p50=3.6ms/p95=7.8ms）。
 * 固定口径与机器负载无关 → 同 seed + 同 budgetMs 必然逐字节一致。
 * 注意：只在「budgetMs 正数且 flag 开」时启用；budgetMs=Infinity 时完全不触发。
 * setBudgetOverrideMs 覆盖值照常经 resolveBudgetMs 流入本口径（管理钩子保留）。
 */
const MS_PER_EVAL = 4;
function resolveFixedBudgetEvals(budgetMs) {
  if (budgetMs === Infinity || !Number.isFinite(budgetMs) || budgetMs <= 0) return Infinity;
  if (!resolveEnvConfig().fixedBudget) return Infinity; // flag 关：不启用固定计数
  return Math.max(1, Math.floor(budgetMs / MS_PER_EVAL));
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
// rollout 策略由调用方注入（默认 tier2 = 历史等价行为，见 DEFAULT_MCTS_PROFILE）；
// 能力层只提供插槽，具体「用哪档策略模拟世界」属引擎/风格层决策，不在此处写死。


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

export function greedyMove(g, seat, policy, rolloutPolicy = DEFAULT_MCTS_PROFILE.rolloutPolicy, shouldYield = null, blockOppLeftMax = DEFAULT_MCTS_PROFILE.blockOppLeftMax) {
  if (rolloutPolicy === 'tier2' || rolloutPolicy === 'tier3') {
    // tier3 单步 30ms（decomp 要为 48 个候选各算一次 estimateHands），rollout 里太贵；
    // tier2 单步 0.35ms 且带 teamplay/bombGuard，是「够强又够快」的折中。
    const mv = policy.decide(g, seat, rolloutPolicy === 'tier3' ? 3 : 2);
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
  return cheapMove(g, seat, shouldYield, blockOppLeftMax);
}

// 原来的快速贪心（保留为兜底 / 对照）
export function cheapMove(g, seat, shouldYield = null, blockOppLeftMax = DEFAULT_MCTS_PROFILE.blockOppLeftMax) {
  const hand = g.hands[seat] || [];
  if (!hand.length) return { action: 'pass' };
  const prev = g.lastPlay ? g.lastPlay.info : null;
  // 快路径：常见同型跟牌直接构造，省掉全量枚举
  if (prev) {
    const quick = fastFollow(hand, g.level, prev);
    if (quick) {
      const partner = (seat + 2) % 4;
      const prevSeat = g.lastPlaySeat;
      if (prevSeat === partner && shouldYield) {
        const y = shouldYield(g, seat, quick);
        if (y.pass) return { action: 'pass' };
      }
      return { action: 'play', cards: quick };
    }
    if (prev.type === 'single' || prev.type === 'pair' || prev.type === 'triple') {
      return { action: 'pass' };      // 快路径确认压不住
    }
  } else {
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
    if (prevSeat === partner && shouldYield) {
      // 传入首选候选的牌型，才能识别「会不会用炸弹压队友」
      const probe = pool.slice().sort((a, b) => sumP(a.cards) - sumP(b.cards))[0];
      const y = shouldYield(g, seat, probe ? probe.cards : null);
      if (y.pass) return { action: 'pass' };
    }
    // 对手快走完 → 不惜代价压（阈值由引擎 profile 注入，默认 3 = 逐字节等价）
    if (oppLeft <= blockOppLeftMax) {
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
  // 【性能 A · 2026-12-14】候选剪枝：只对「张数最多的前 K 个」算 estimateHands。
  // 根因：这一段在 rollout 热路径上（25 世界 × 5 候选 × 40 步），而每个候选都要跑一次
  //   estimateHands（内部再循环 13 轮 enumeratePlays）→ 单次领出 28ms，一次决策放大到秒级。
  // 依据（reports/v2-tier4-perf-diagnosis-1214.md）：CPU 采样里 enumeratePlays 占 50.9%。
  // 权衡实测（40 局）：K=12 → 提速 4.3×（28.1→3.9ms），仍命中全量最优 92.5%。
  // 开关 GD_MCTS_LEAD_TOPK：默认 0 = 不剪枝（旧行为逐字节不变）；K>0 才启用。
  const topK = resolveLeadTopK();
  let leadPool = leadOpts;
  if (topK > 0 && leadOpts.length > topK) {
    // 按张数降序取前 K（同张数保持原枚举顺序，保证可复现）
    leadPool = leadOpts
      .map((o, i) => ({ o, i }))
      .sort((a, b) => (b.o.cards.length - a.o.cards.length) || (a.i - b.i))
      .slice(0, topK)
      .map((x) => x.o);
  }
  let bestCards = null, bestAfter = Infinity, bestLen = 0;
  for (const o of leadPool) {
    // 炸弹留到后面（模拟里不轻易炸）
    if (BOMB.has(o.info.type) && leadPool.length > 1) continue;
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
export function payoff(g, seat, profile = null) {
  const P = resolveProfile(profile).payoff;
  const partner = (seat + 2) % 4;
  const opps = [(seat + 1) % 4, (seat + 3) % 4];
  const fr = g.finishRank || {};

  // 主信号：终局谁走完。掼蛋胜负只认名次，不认「手数」。
  const myRank = fr[seat];
  const parRank = fr[partner];
  const oppBest = Math.min(...opps.map((s) => fr[s] || 9));

  if (myRank || parRank) {
    const best = Math.min(myRank || 9, parRank || 9);
    if (best === 1) return P.rankFirst;     // 我方一游 = 赢
    if (best < oppBest) return P.rankSecond - best * P.rankStep;
    return P.rankLose + best * P.rankStep;
  }
  if (oppBest < 9) return P.oppFinish;     // 对方走完而我没走完 = 输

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
  return (oppHands - myBest) * P.handDiffWeight;
}

/**
 * 在给定世界里从当前局面跑到结束（或步数上限），返回最终收益
 */
export function rollout(g, seat, maxSteps = MECH_DEFAULTS.maxSteps, policy = null, rolloutPolicy = DEFAULT_MCTS_PROFILE.rolloutPolicy, shouldYield = null, profile = null, injectedPayoffFn = null) {
  // 绝对估值路线已判死：始终打满步数（未分胜负）后走 payoff，无 value 融合。
  const prof = resolveProfile(profile);
  const blockOppLeftMax = prof.blockOppLeftMax;
  let steps = 0;
  while (g.phase === PHASE.PLAYING && steps < maxSteps) {
    const s = g.currentSeat;
    const mv = greedyMove(g, s, policy, rolloutPolicy, shouldYield, blockOppLeftMax);
    let res = gamePlay(g, s, mv.action === 'pass' ? null : mv.cards, mv.action);
    if (!res.ok) {
      const opts = enumeratePlays(g.hands[s] || [], g.level, g.lastPlay ? g.lastPlay.info : null);
      res = opts.length
        ? gamePlay(g, s, opts[0].cards, 'play')
        : gamePlay(g, s, null, 'pass');
      if (!res.ok) break;
    }
    steps++;
    if (res.finished || Object.keys(g.finishRank || {}).length > 0) break;
  }

  // P0 可插拔插槽：默认 payoffFn = 本模块 payoff（逐字节等价）；由调用方经 opts 注入。
  return (injectedPayoffFn ?? payoff)(g, seat, profile);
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
  const profile = resolveProfile(opts.profile);
  const nWorlds = opts.worlds ?? MECH_DEFAULTS.worlds;
  const maxSteps = opts.maxSteps ?? MECH_DEFAULTS.maxSteps;
  // 【L0 时钟修复 2026-12-06】时间预算 = 机器负载输入，同 seed 结果会随机器忙闲漂移。
  // 默认关闭（Infinity = 固定世界数）→ 完全可复现；需回退旧行为时显式设置
  // GD_MCTS_TIME_BUDGET=1（任何进程都生效，线上兜底用；离线工具/自检/对打台勿设）。
  const budgetMs = resolveBudgetMs(opts.timeBudgetMs);
  const deadline = Date.now() + budgetMs;
  // 【P1 固定预算】flag 开：把毫秒预算换算成固定的 world×candidate 评估计数上限；
  // flag 关（默认）：fixedCap=Infinity → budgetHit 走原 Date.now() 墙钟比较，逐字节等价。
  const fixedCap = resolveFixedBudgetEvals(budgetMs);
  const rng = makeRng(opts.seed ?? MECH_DEFAULTS.seed);
  const shouldYield = opts.policy?.shouldYield || null;
  // 【P1-2】flag 开时收集本轮采样世界，挂在返回数组上供 evalPass 复用
  //（与 worldsUsed 同模式）。flag 关时 result.sampleWorlds 为 undefined，
  // 不新增任何采样/计算 → 逐字节等价。
  const sameWorld = resolvePassSameWorld();
  const worldsOut = sameWorld ? [] : null;

  const result = cands.map((c) => ({ ...c, mctsScore: 0, mctsN: 0 }));
  let used = 0;
  let evals = 0;
  const budgetHit = () => fixedCap !== Infinity
    ? evals >= fixedCap
    : (budgetMs !== Infinity && Date.now() > deadline);

  for (let k = 0; k < nWorlds; k++) {
    if (budgetHit()) break;
    const world = sampleWorld(game, seat, rng, opts);
    if (worldsOut) worldsOut.push(world);
    used++;
    for (const c of result) {
      if (budgetHit()) break;
      evals++;
      const g = forkWorld(game, seat, world);
      // 我先出这个候选
      const r = gamePlay(g, seat, c.cards, 'play');
      if (!r.ok) { c.mctsScore += MECH_DEFAULTS.illegalScore; c.mctsN++; continue; }
      let sc;
      if (r.finished) {
        sc = profile.payoff.rankFirst;              // 一手走完 = 最好（默认 100 = 逐字节等价）
      } else {
        // P0 可插拔插槽：默认 rolloutFn=rollout / payoffFn=payoff（经 rollout 末行），逐字节等价。
        const rolloutFn = opts.rolloutFn ?? rollout;
        sc = rolloutFn(g, seat, maxSteps, opts.policy, opts.rolloutPolicy ?? profile.rolloutPolicy, shouldYield, opts.profile, opts.payoffFn ?? null);   // 继续 rollout
      }
      c.mctsScore += sc;
      c.mctsN++;
    }
  }

  for (const c of result) c.mctsScore = c.mctsN ? c.mctsScore / c.mctsN : MECH_DEFAULTS.illegalScore;
  result.worldsUsed = used;
  if (worldsOut) result.sampleWorlds = worldsOut;
  return result;
}

/**
 * 顶层决策：在 MCTS 之上保留必须的硬规则
 * @returns {{action:'play'|'pass', cards?:Array, source:string}}
 */
export function decideMCTS(game, seat, opts = {}) {
  const profile = resolveProfile(opts.profile);
  // 队友让权硬规则由引擎层通过 policy 注入（能力层不 reverse-import 引擎的 decision_base）。
  const shouldYield = opts.policy?.shouldYield || null;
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
  if (prev && game.lastPlaySeat === partner && shouldYield) {
    const y = shouldYield(game, seat);
    if (y.pass) return { action: 'pass', source: 'let-partner', reason: y.reason };
  }

  // 硬规则 3：对手剩 ≤N 张且能压 → 必压（选最便宜的能压牌；N 由引擎 profile 注入，默认 3）
  if (prev && oppMin <= profile.blockOppLeftMax) {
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
  // 曾在此处实验过将 ai.js 的炸弹纪律移植进 MCTS 候选筛选（GD_BOMB_TIMING 开关），
  // 实测同档碰撞 45.4%/240 局，负收益；默认关闭即死代码，已于 P1 收尾阶段移除。
  // 结论见 reports/game-p1-engine.md。
  const pushCand = (o) => {
    if (!o || !o.cards) return;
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
    ? heuristicDecideWithCfg(game, seat, seedCfg, opts.styleKnobs, opts.policy)
    : opts.policy.decide(game, seat, brainTier, opts.styleKnobs);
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
    if (cands.length >= (opts.topK ?? profile.topK)) break;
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
  // 【P1-2】flag 开：把 mctsRank 采样的同一批 worlds 交给 evalPass 复用；
  // flag 关：ranked.sampleWorlds 为 undefined → evalPass 走旧异或种子世界。
  const ranked = mctsRank(game, seat, presorted, opts);
  ranked.sort((a, b) => b.mctsScore - a.mctsScore);
  // P0 可插拔插槽：passEvaluator 默认 = evalPass（逐字节等价）。
  const passEvaluator = opts.passEvaluator ?? evalPass;
  const passed = passEvaluator(game, seat, opts, ranked.sampleWorlds);
  if (passed.score > ranked[0].mctsScore) {
    return { action: 'pass', source: 'mcts-pass' };
  }
  return { action: 'play', cards: ranked[0].cards, source: 'mcts-play' };
}

/**
 * 评估「过牌」的收益：在同样的采样世界里，我过牌后继续 rollout
 * 【P1-2】worlds 非空时直接复用（与 mctsRank 同批世界）；为空时保留旧的
 * ^ 0x9e3779b9 独立种子采样 → 默认逐字节等价。
 */
export function evalPass(game, seat, opts = {}, worlds = null) {
  const shouldYield = opts.policy?.shouldYield || null;
  const nWorlds = opts.worlds ?? MECH_DEFAULTS.worlds;
  const maxSteps = opts.maxSteps ?? MECH_DEFAULTS.maxSteps;
  const budgetMs = resolveBudgetMs(opts.timeBudgetMs);
  const deadline = Date.now() + budgetMs;
  // 【P1 固定预算】evalPass 按 world 计数（每次循环 1 个 world×pass 评估）；
  // flag 关（默认）：fixedCap=Infinity → 走原 Date.now() 墙钟比较，逐字节等价。
  const fixedCap = resolveFixedBudgetEvals(budgetMs);
  const rng = makeRng((opts.seed ?? MECH_DEFAULTS.seed) ^ 0x9e3779b9);
  let sum = 0, n = 0, evals = 0;
  const budgetHit = () => fixedCap !== Infinity
    ? evals >= fixedCap
    : (budgetMs !== Infinity && Date.now() > deadline);
  for (let k = 0; k < nWorlds; k++) {
    if (budgetHit()) break;
    evals++;
    // flag 开且本批世界已采样完 → 复用；否则按旧路径独立采样。
    const world = (worlds && k < worlds.length) ? worlds[k] : sampleWorld(game, seat, rng, opts);
    const g = forkWorld(game, seat, world);
    const r = gamePlay(g, seat, null, 'pass');
    if (!r.ok) { sum += MECH_DEFAULTS.illegalScore; n++; continue; }
    const rolloutFn = opts.rolloutFn ?? rollout;
    sum += rolloutFn(g, seat, maxSteps, opts.policy, opts.rolloutPolicy ?? resolveProfile(opts.profile).rolloutPolicy, shouldYield, opts.profile, opts.payoffFn ?? null);
    n++;
  }
  return { score: n ? sum / n : MECH_DEFAULTS.illegalScore, n };
}
