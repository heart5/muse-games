// Guandan-RL v3「潜渊 Abyss」——学习型引擎（guandan-rl 接入，P0 最小可用）。
//
// 与 v1（搜索驱动）/ v2（知识驱动）的根本差异：v3 是**深度强化学习引擎**，
// 决策由 guandan-rl 的 neural network（guandan-medium.pt）给出，对规则对手
// 实测胜率 91%（50 副=100 局）。
//
// 架构：v3 不包含任何模型/推理代码，而是**经 HTTP 调 HCX 上的常驻决策服务**
// （tools/gd_decide_server.py，端口 7101）。v3 引擎只负责：
//   1. 牌编码双向映射（本平台牌对象 ↔ guandan-rl card_type 整数）
//   2. 局面序列化（game → HTTP 请求）
//   3. 同步 HTTP 桥接（worker + Atomics.wait，不改引擎接口）
//   4. 规则适配（拒绝 guandan-rl 可能打出的本平台非法牌型 → 回退 v2）
//
// 关键约束（变更 B 灰度的安全边界）：
//   - 只处理「出牌阶段」决策；进贡/还贡阶段回退内置 aiTributeCard
//     （C4 起仅还贡接入共享策略，GD_V3_TRIBUTE_REUSE=0 显式关；进贡仍强制最大牌）
//   - 跟牌场景传 last_move（服务端用 classify_cards 反推 kind/key，零手写映射）
//   - 规则差异 2（纯百搭对三带二）在本层用 identify() 校验拦截，非法即回退
//   - HTTP 失败/超时一律回退 v2（兜底，绝不因网络问题让 AI 卡死或出错）
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { RANKS, SUITS } from '../rules.js';
import { identify, canBeat } from '../identify.js';
import { PHASE, aiTributeCard } from '../game.js';
import { decideTributeFor } from '../tribute.js';
import { decide as v2Decide } from './v2.js';
import { V3_CAPABILITIES } from '../capabilities.js';
import { enumeratePlays } from '../foundation/enumeration.js';
import { shouldYieldToPartner } from './shared/decision_base.js';

export const id = 'v3';
export const name = '潜渊 Abyss';
export const meta = Object.freeze({
  id,
  name,
  label: 'Guandan-RL v3 (guandan-rl)',
  core: 'guandan-rl 深度强化学习引擎（HTTP 调 HCX gd_decide_server.py:7101）',
  // 统一能力标签口径：标签真源落在 capabilities.js 的 V3_CAPABILITIES（单一真源），
  // 与 v1/v2 的 meta.capabilities 结构一致；内容与改动前逐字节相同（deep-rl/neural-policy/guandan-rl）。
  capabilities: [...V3_CAPABILITIES.tags],
  baseline: '对规则对手 91% 胜率（50 副=100 局）',
  frozen: false,
});

// ── v3 的 MCTS 性格 profile（方案 A · 2026-12-16）─────────────────────
// 结构对齐 v1 的 V1_MCTS_PROFILE / v2 的 V2_MCTS_PROFILE（payoff 六子键 +
// rolloutPolicy + blockOppLeftMax + topK），供 profile schema 校验与工厂接口统一使用。
// 注意：v3 走 Python/RL 主路径，**不消费**本表（见 V3_CAPABILITIES.mctsProfileConsumed=false）；
// 初值取当前共享口径（与 v1/v2 相同），本轮仅为结构对齐，不参与任何决策、零行为变化。
// 与 v1/v2 各持独立常量引用，将来若 v3 接入 MCTS 性格可各自调参互不影响。
export const V3_PROFILE = Object.freeze({
  payoff: Object.freeze({
    rankFirst: 100,        // 我方一游 = 赢
    rankSecond: 60,        // 名次映射基数：best<opp 时 60 - best*5
    rankLose: -60,         // 名次映射基数：best>opp 时 -60 + best*5
    oppFinish: -100,       // 对方先走完而我未走完 = 输
    rankStep: 5,           // 名次每级的增减量
    handDiffWeight: 0.25,  // (对手手数 - 我方最快手数) × 该权重
  }),
  rolloutPolicy: 'tier2',  // rollout 用 tier2 模拟对手
  blockOppLeftMax: 3,      // 硬规则：对手剩 ≤3 张能压则必压
  topK: 5,                 // 候选 topK 默认（启发式种子 + 张数补位）
});

// ── 牌编码：本平台牌对象 ↔ guandan-rl card_type ──────────────────────────
// card_type = rank*4 + suit；rank 0..12（0=2, 8=10, 9=J, 10=Q, 11=K, 12=A）；suit 0..3（♠♥♣♦）；52=小王 53=大王
// A1：花色序映射不再内联字面量，直接由 L0 唯一花色表 rules.SUITS 派生（值逐字节相同）。
const SUIT_INDEX = Object.fromEntries(SUITS.map((s, i) => [s, i]));

function cardToType(card, level) {
  if (card.isJoker) return card.isBig ? 53 : 52;
  const r = RANKS.indexOf(card.rank);
  const s = SUIT_INDEX[card.suit];
  if (r < 0 || s === undefined) return -1;
  return r * 4 + s;
}

// 从 hand（牌对象数组）里按 card_type 找回对应牌对象（两副牌有重复，按实例计数）
function typeToCards(types, hand) {
  // 建立 card_type → 剩余牌对象 的映射（同 card_type 的牌按出现顺序）
  const byType = new Map();
  for (const c of hand) {
    const t = cardToType(c, levelOfHand);
    if (t < 0) continue;
    if (!byType.has(t)) byType.set(t, []);
    byType.get(t).push(c);
  }
  const out = [];
  const used = new Map(); // card_type → 已用次数
  for (const t of types) {
    const list = byType.get(t) || [];
    const idx = used.get(t) || 0;
    if (idx < list.length) {
      out.push(list[idx]);
      used.set(t, idx + 1);
    }
  }
  return out;
}

// levelOfHand：临时变量，供 typeToCards 里 cardToType 用（见 decide 里赋值）
let levelOfHand = '2';

// ── 同步 HTTP 桥接 ────────────────────────────────────────────────────────
// worker 懒初始化（首次 decide 才创建，避免模块加载副作用），
// 主线程 Atomics.wait 同步阻塞等结果（见 v3_worker.js）。
const SAB_SIZE = 4 + 4096; // offset(1个Int32) + 结果字节(最多4KB)

// A5：env/端口配置归口。解析逻辑逐字保留原读取点口径，只把「从哪读」集中。
// 多机集群：决策服务在 HCX:7101，其它节点需经公网地址连过去。
// 默认 127.0.0.1 保持本地/生产单机逐字节等价；只有显式设 GD_DECIDE_HOST 才改写目标。
function resolveV3Config(env = process.env) {
  return {
    port: Number(env.GD_DECIDE_PORT || 7101),
    url: env.GD_DECIDE_URL || '/decide',
    host: env.GD_DECIDE_HOST || '127.0.0.1',
  };
}
// 单测/调试用导出：默认仍读 process.env，不改变任何生产路径（与 P0 resolveEnvConfig 同构）。
export { resolveV3Config };

// 生产路径仍在模块加载时解析一次（与改动前逐字节等价）：默认 127.0.0.1:7101/decide。
const V3_CONFIG = resolveV3Config();

// ── 阶段2（2026-12-16）：历史上下文开关 ──────────────────────────────────
// payload 追加 history/played/lastPlayer/passes/finished，把对局历史喂给 RL
// （此前 set_view 强制清零，历史恒空）。2026-12-16 集群 400 局 tier5 v3@v1
// 配对镜像：92.3%（369:31），95%CI[89.6,94.9]，z=16.90 p≈0 → **采纳为默认开**。
// GD_V3_HISTORY=0 显式关闭（回到旧的空历史逐字节等价行为，可复现对照）。
// 未设 env → 默认开（生产默认即带历史）。
function resolveV3History(env = process.env) {
  return env.GD_V3_HISTORY !== '0';
} // 单测/调试用导出；默认读 process.env
export { resolveV3History };
const V3_HISTORY = resolveV3History();

let worker = null;
let sab = null;

function ensureWorker() {
  if (worker) return;
  sab = new SharedArrayBuffer(SAB_SIZE * 4);
  worker = new Worker(fileURLToPath(new URL('./v3_worker.js', import.meta.url)));
  // Worker 不阻止进程退出：测试/短命脚本里 lazy 创建的 worker 不应挂住事件循环。
  // 生产 server 有其他监听句柄保活，Atomics.wait 期间 worker 作为消息目标仍正常工作。
  worker.unref?.();
}

// ── 故障熔断器（2026-12-17 · A4 配套，默认开）─────────────────────────────
// 痛点：v3 是默认引擎，决策服务（HCX:7101）挂掉/网络断时，每个 AI 决策都要干等
// 6s 超时才回退 v2，且 Atomics.wait 同步阻塞主线程——多房间同时在线 = N×6s 串行
// 卡顿雪崩（v3 全局单 worker 本就串行）。熔断器让连续失败后**直接快速回退**，
// 不再发注定失败的 HTTP；服务恢复后自动半开探测，无需重启。
//
// 设计约束（与体系红线对齐）：
//   - **零时钟**：只用请求计数（faliures/successes），不读 Date.now()——确定性红线
//     （决策路径禁止墙上时钟，见 docs/L1-HANDOFF.md §5）。
//   - 只统计**传输层失败**（HTTP 超时/错误/响应截断/JSON 解析失败 → syncDecide 返 null）；
//     sanitizeMove 的规则性回退（非法牌型等）不算失败——那是正常适配，不是故障。
//   - 正常路径零改动：服务健康时 fuseOpen() 恒 false，行为与改动前逐字节等价。
//   - env GD_V3_FUSE=0 显式关闭（回到每次都硬试 6s 的旧行为）；未设/其他值 → 默认开。
//   - 阈值与探测间隔为内部常量（机制非性格，与 mcts.js MECH_DEFAULTS 同口径）。
const FUSE_THRESHOLD = 2;   // 连续失败 2 次 → 熔断（2 次已足以区分「偶发抖动」与「服务挂了」）
const FUSE_PROBE_EVERY = 10; // 熔断期间每 10 次决策放行 1 次「半开探测」，成功即复位

function resolveV3Fuse(env = process.env) {
  return env.GD_V3_FUSE !== '0';
}
export { resolveV3Fuse };
const V3_FUSE = resolveV3Fuse();

// 模块级熔断状态（跨房间共享：决策服务是全局单例，故障也是全局的）
const fuse = { failures: 0, opens: 0, decisions: 0 };

// 只读观测快照（2026-12-18）：把内存里的熔断状态暴露给平台层落库/巡检。
// 绝不改动 fuse 本身、不读时钟、不进决策分支——纯观测，正常路径零行为变化。
function fuseSnapshot() {
  return {
    failures: fuse.failures,          // 当前连续传输失败数
    opens: fuse.opens,                // 累计触发熔断次数（fuseOpen 首次打开时 +1）
    decisions: fuse.decisions,        // 熔断期累计被拦截的决策数
    threshold: FUSE_THRESHOLD,
    enabled: V3_FUSE,
  };
}

function fuseOpen() {
  if (!V3_FUSE) return false;
  if (fuse.failures < FUSE_THRESHOLD) return false;
  // 累计熔断次数：decisions===0 表示本次熔断周期刚开始（fuseRecord 成功时会归零）
  if (fuse.decisions === 0) fuse.opens++;
  fuse.decisions++;
  // 半开探测：熔断期间每 PROBE_EVERY 次决策放行一次真实请求（取模，零时钟）
  return fuse.decisions % FUSE_PROBE_EVERY !== 0;
}

function fuseRecord(ok) {
  if (!V3_FUSE) return;
  if (ok) {
    fuse.failures = 0;   // 任何一次成功（含半开探测成功）→ 完全复位
    fuse.decisions = 0;
  } else {
    fuse.failures++;
  }
}

// 同步 HTTP 调用：返回 { move:[kind,key,cards] } 或 null（失败/超时）
function syncDecide(payload) {
  ensureWorker();
  const view = new Int32Array(sab);
  view[0] = 0; // 清零结果长度
  worker.postMessage({ sab, offset: 0, url: V3_CONFIG.url, port: V3_CONFIG.port, host: V3_CONFIG.host, payload });
  const ok = Atomics.wait(view, 0, 0, 6000); // 最多等 6s（正常 ~32ms）
  const n = view[0];
  if (ok === 'timed-out' || n <= 0) return null;
  const bytes = new Uint8Array(sab, 4 * 4, n);
  try {
    return JSON.parse(Buffer.from(bytes).toString('utf8'));
  } catch {
    return null;
  }
}

// ── 局面序列化 ────────────────────────────────────────────────────────────
function levelToInt(level) {
  return RANKS.indexOf(level); // '2'→0 ... 'A'→12
}

function gameToPayload(game, seat) {
  const levelInt = levelToInt(game.level);
  if (levelInt < 0) return null;
  const hands = [0, 1, 2, 3].map((p) => {
    const h = game.hands[p] || [];
    return h.map((c) => cardToType(c, game.level)).filter((t) => t >= 0);
  });
  // last：上一手牌（若有且不是自己领出）
  let last = null;
  if (game.lastPlay && game.lastPlaySeat !== seat && game.lastPlay.cards?.length) {
    last = game.lastPlay.cards.map((c) => cardToType(c, game.level)).filter((t) => t >= 0);
  }
  const base = {
    level: levelInt,
    current: seat,
    hands,
    last,
  };
  if (!V3_HISTORY) return base;
  // ── 阶段2：把对局历史喂给 RL（2026-12-16 采纳后默认开；GD_V3_HISTORY=0 可显式关闭）──
  const payload = {
    ...base,
    history: buildHistory(game),
    played: buildPlayed(game),
    lastPlayer: Number.isInteger(game.lastPlaySeat) ? game.lastPlaySeat : seat,
    passes: game.passCount || 0,
    finished: (game.finished || []).slice(),
  };
  return payload;
}

// 历史序列化：history 每条 → [seat, cards]，与 guandan-rl history() 的 (p,kind,key,cards)
// 对齐由服务端完成（服务端用 _core.classify_cards 反推 kind/key，与 last 同一条路，
// 零手写映射）。这里只发本平台能确定的 seat + card_type 数组。
function buildHistory(game) {
  const out = [];
  const lvl = game.level;
  for (const h of game.history || []) {
    if (!h || h.action !== 'play' || !Array.isArray(h.cards) || h.cards.length === 0) continue;
    const cards = h.cards.map((c) => cardToType(c, lvl)).filter((t) => t >= 0);
    if (!cards.length) continue;
    out.push([h.seat, cards]);
  }
  return out;
}

// 已出牌（每人）：从 history 的 play 条目按座位累计 card_type 列表。
function buildPlayed(game) {
  const played = [[], [], [], []];
  const lvl = game.level;
  for (const h of game.history || []) {
    if (!h || h.action !== 'play' || !Array.isArray(h.cards)) continue;
    for (const c of h.cards) {
      const t = cardToType(c, lvl);
      if (t >= 0) played[h.seat].push(t);
    }
  }
  return played;
}

// ── 规则适配：校验 guandan-rl 返回的牌在本平台是否合法 ────────────────────
// 差异 2：guandan-rl 允许「三同张 + 两张红桃级牌(百搭)」作三带二，本平台不支持。
// 这里用本平台 identify() 校验：返回的牌必须能被识别、且与上一手同型/压得过。
function sanitizeMove(game, seat, move, reject = null) {
  const fail = (reason) => { if (reject && !reject.kind) reject.kind = reason; return null; };
  if (!move || !Array.isArray(move) || move.length < 3) return fail('malformed');
  const [kind, key, cards] = move;
  // kind=0 是 pass（过牌）：与 game.js:195-199 对齐，领出方不能过
  //（game.lastPlay 不存在或 lastPlaySeat === seat 即领出；否则 play() 会报错）
  if (kind === 0) {
    if (!game.lastPlay || game.lastPlaySeat === seat) return fail('pass-on-lead');
    return { action: 'pass' };
  }
  if (!Array.isArray(cards) || cards.length === 0) return fail('empty-cards');

  const hand = game.hands[seat] || [];
  const myCards = typeToCards(cards, hand);
  // 找不回的牌（编码映射失败）→ 回退
  if (myCards.length !== cards.length) return fail('card-map');

  // 本平台 identify 校验
  let info;
  try {
    info = identify(myCards, game.level);
  } catch {
    return fail('identify-throw');
  }
  if (!info) return fail('unidentified'); // 本平台不认这个牌型（含纯百搭对三带二）→ 回退

  // 跟牌校验：必须能压过上一手（防御性兜底，guandan-rl 正常不会给出压不过的牌）
  let prevInfo = game.lastPlay && game.lastPlaySeat !== seat ? game.lastPlay.info : null;
  if (game.lastPlay && game.lastPlaySeat !== seat && !prevInfo && game.lastPlay.cards?.length) {
    // 上一手 info 缺失（异常）→ 用本平台 identify 补算，保证 canBeat 仍生效
    try { prevInfo = identify(game.lastPlay.cards, game.level); } catch { prevInfo = null; }
  }
  if (prevInfo && !canBeat(info, prevInfo)) {
    // 歧义牌型（如 88 99 + 2 百搭 = 三连对 / 钢板）：复用 game.js:222-229 的
    // 候选恢复逻辑，按能压过上一手的候选成立；无候选才回退。
    const alt = (info.alts || []).find((a) => canBeat(a, prevInfo));
    if (alt) return { action: 'play', cards: myCards, info: alt };
    return fail('cannot-beat'); // 压不过 → 回退
  }

  return { action: 'play', cards: myCards, info };
}

// ── 回退原因分类（2026-12-25 · 纯观测，不进任何决策分支）────────────────────
// v3Fallback 取值：transport / sanitize / fuse / tribute / payload。
// 只在回退时给返回的动作对象附加观测字段；服务健康且动作合法时返回原对象不包装，
// 决策动作（action/cards/info/reason 等）逐字节不变。
// 确定性红线（docs/L1-HANDOFF.md §5）：不读 Date.now()/performance.now()，
// 不用任何时钟做耗时测量，避免隐式决策输入与跨机负载漂移。
function withFallback(mv, reason, extra) {
  if (!mv || typeof mv !== 'object') return mv;
  return { ...mv, v3Fallback: reason, ...(extra || {}) };
}

// ── C1 · B3 L0 候选复评（2026-12-28 采纳后默认开，GD_V3_L0_POST=0 显式关）──
// 目标：实战复盘中 v3 的致命漏走/抢队友牌权问题（189 例一手可走完却 pass、
// E1 队友已走完仍压、E4 领出炸弹空放）。复用 L0 客观积木在 sanitizeMove 之后做
// 三道轻量复评，不改 RL 模型与 HCX Rust，纯计数零时钟（确定性红线）。
//   P0 一把走完 → 直接出（对手临门时优先；队友已走完/≤3 张时不抢）
//   P1 绝不炸队友（shouldYieldToPartner）
//   P2 领出炸弹且手有余牌 → 禁止空放（有非炸弹领出时优先）
// 2026-12-28 400 对 tier5 镜像 A/B（v3@v2）：89.75%（718:82），CI95[87.45,91.67]
// → **采纳默认开**（未设 env 即生效）；GD_V3_L0_POST=0 显式关闭回到逐字节等价旧路径。
// 口径订正（2026-12-29）：该 89.75%（718:82）是 v3+C1 vs v2 引擎镜像、无 C1 OFF 臂，
// 非 C1 开关 A/B；已改 per-decision，待 v3@v3 真 ON/OFF 复核。
//   - readTiming=per-decision（每次 postprocessL0 实时读 process.env，禁止模块级常量缓存；
//     否则同进程按座位切 env 的 mirror-seed A/B 会退化成死开关、两臂同配置）；
function resolveV3L0Post(env = process.env) {
  return env.GD_V3_L0_POST !== '0';
}
export { resolveV3L0Post };

// ── C4 · v3 还贡接入共享策略（2026-12-29；用户决定生产默认开，GD_V3_TRIBUTE_REUSE=0 显式关）──
// 复用 L0 共享贡还入口 decideTributeFor(game, seat, true) → chooseTributeAction →
// chooseReturn（三原则/双模式：同队投桃报李 / 对手拆桥断后），与 v2 同一实现，
// 不复制策略、不内联牌力字面量、零时钟。
// 范围严格限定为「还贡」（tributeTask.kind==='return'）：
//   - 进贡（kind==='tribute'）无选择权，decideTributeFor 恒返回 null，
//     由 aiTributeCard / 内置规则强制交最大牌，语义与默认路径完全一致；
//   - 策略无解时仍回退 aiTributeCard 兜底，不死锁；
//   - readTiming=per-decision（每次贡还决策实时读 process.env，禁止模块级常量缓存；
//     否则同进程按座位切 env 的 mirror-seed A/B 会退化成死开关、两臂同配置）；
//   - 400 对 v3@v3 镜像 A/B 51.5%（412:388，CI95[48.04,54.95]）判中性；2026-12-29 用户按机制判断
//     「还得好对整体牌局有助益、效应不会明显」，决定生产默认开并部署，GD_V3_TRIBUTE_REUSE=0 显式关闭
//     回逐字节等价旧路径；证据与处置见 reports/c4-tribute-ab-reeval-20261229.md。
function resolveV3TributeReuse(env = process.env) {
  return env.GD_V3_TRIBUTE_REUSE !== '0';
}
export { resolveV3TributeReuse };

// ── E5 · 非收官过炸弹抑制（2026-12-29；默认关，GD_V3_OVERBOMB_SUPPRESS=1 显式开）──
// 真人对局复盘 post-C4 652 手发现 6/652=0.92%「有非炸可压却甩炸弹」（E5，
// reports/realgame-audit-20261229.md）。仅在 P2 之后做轻量替代：非领出、非一把走完、
// 活跃对手 >2 张、当前动作是炸弹时，若枚举出可压且非炸弹、非一把走完的替代即改出该替代；
// 不碰 RL 模型、不内联牌力字面量、零时钟。
//   - readTiming=per-decision（每次 postprocessL0 实时读 process.env，禁止模块级常量缓存，
//     配合 arena_core 按座位切值的 mirror-seed 真 ON/OFF A/B）；
//   - 默认 '0'（OFF）：逐字节保持既有行为，不部署、不改生产默认。
function resolveV3OverbombSuppress(env = process.env) {
  return env.GD_V3_OVERBOMB_SUPPRESS === '1';
}
export { resolveV3OverbombSuppress };

// ── P1 · 非炸压活跃队友抑制（2027-01-03；默认关，GD_V3_STEAL_PARTNER_SUPPRESS=1 显式开）──
// 真人对局复盘 m147–164 / 1098 AI 决策：非炸压活跃队友 15 例 = 1.37%（C1 P1 只拦炸弹，
// 不拦单张/对子等非炸压队友，见 reports/realgame-audit-20270103.md §3）。仅在 P2/P3 之后
// 做轻量让权：队友领出、队友仍活跃（剩牌>0）、对手未临门（oppMin>2）、我是非炸弹跟牌、
// 非一把走完时，若不会把对手放走（没有更优顶牌压力）则改为 pass；不碰 RL 模型、
// 不内联牌力字面量、零时钟。
//   - readTiming=per-decision（每次 postprocessL0 实时读 process.env，禁止模块级常量缓存，
//     配合 arena_core 按座位切值的 mirror-seed 真 ON/OFF A/B）；
//   - 默认 '0'（OFF）：逐字节保持既有行为，不部署、不改生产默认。
function resolveV3StealPartnerSuppress(env = process.env) {
  return env.GD_V3_STEAL_PARTNER_SUPPRESS === '1';
}
export { resolveV3StealPartnerSuppress };

function isBombPlay(play) {
  // L0 identify() 的炸弹牌型：type='bomb'（含同花顺 isFlush=true，label 为中文）。
  const info = play && play.info;
  return !!info && (info.type === 'bomb' || Number(info.bombLevel) > 0);
}

export function postprocessL0(game, seat, mv) {
  if (!mv || !resolveV3L0Post() || mv.action !== 'play' || !Array.isArray(mv.cards)) return mv;
  const hand = game.hands[seat] || [];
  const total = hand.length;
  if (total === 0) return mv;
  const partner = (seat + 2) % 4;
  const partnerLeft = (game.hands[partner] || []).length;
  const oppMin = Math.min((game.hands[(seat + 1) % 4] || []).length,
                          (game.hands[(seat + 3) % 4] || []).length);

  // P0：一把走完的牌直接出；但若队友已走完或≤3张且正在领牌，不抢队友牌权。
  // 仅当自己不是「无对手可拦的稳头游」时才让（对手最少剩牌 > 我手牌数时让队友走更优）。
  if (mv.cards.length === total) {
    const lp = game.lastPlay;
    const partnerLeading = lp && lp.seat === partner;
    if (!(partnerLeading && partnerLeft <= 3 && oppMin > total)) return mv;
    return { action: 'pass', v3L0Post: 'yield-finish' };
  }

  // P1：绝不炸队友（复用 L0 共享让权规则，防御 E1 队友已走完仍压）
  const y = shouldYieldToPartner(game, seat, mv.cards);
  if (y.pass && isBombPlay(mv)) return { action: 'pass', v3L0Post: 'yield-bomb' };

  // P2：领出炸弹且手有余牌（空放，E4）→ 改选非炸弹领出
  const isLead = !game.lastPlay || game.lastPlaySeat === seat;
  if (isLead && mv.cards.length < total && isBombPlay(mv)) {
    let plays;
    try { plays = enumeratePlays(hand, game.level, null); } catch { return mv; }
    const alt = plays.find((p) => !isBombPlay(p) && p.cards && p.cards.length < total);
    if (alt) return { action: 'play', cards: alt.cards, info: alt.info, v3L0Post: 'no-lead-bomb' };
  }

  // P3（E5）：非收官跟牌过炸弹 → 有可压的非炸弹替代则改出非炸（默认关，=1 显式开）
  if (resolveV3OverbombSuppress() && !isLead && mv.cards.length < total && oppMin > 2 && isBombPlay(mv)
      && game.lastPlay && game.lastPlay.info) {
    let plays;
    try { plays = enumeratePlays(hand, game.level, game.lastPlay.info); } catch { return mv; }
    const alt = plays.find((p) => !isBombPlay(p) && p.cards && p.cards.length < total
                             && canBeat(p.info, game.lastPlay.info));
    if (alt) return { action: 'play', cards: alt.cards, info: alt.info, v3L0Post: 'no-overbomb' };
  }

  // P1-新（非炸压队友）：队友领出且活跃、对手未临门时，非炸弹跟牌改为 pass
  if (resolveV3StealPartnerSuppress() && !isLead && !isBombPlay(mv) && mv.cards.length < total
      && game.lastPlay && game.lastPlay.seat === partner && partnerLeft > 0 && oppMin > 2) {
    return { action: 'pass', v3L0Post: 'yield-partner-nonbomb' };
  }
  return mv;
}

// ── 统一决策接口 ──────────────────────────────────────────────────────────
export function decide(game, seat, tier = 2, styleKnobs) {
  // 1) 进贡/还贡阶段：不接 guandan-rl；C4 flag 开时还贡复用共享策略，其余仍回退内置
  if (game.phase === PHASE.TRIBUTE && game.tributeTask && game.tributeTask.from === seat) {
    if (resolveV3TributeReuse()) {
      const r = decideTributeFor(game, seat, true);
      if (r && r.card) return { action: 'tribute', card: r.card, reason: r.reason };
    }
    const card = aiTributeCard(game, seat);
    if (card) return { action: 'tribute', card, reason: '进贡强制交最大牌（v3 不接贡还策略）', v3Fallback: 'tribute' };
  }

  // 2) 非出牌阶段：直接回退 v2
  if (game.phase !== PHASE.PLAYING) {
    return withFallback(v2Decide(game, seat, tier, styleKnobs), 'tribute');
  }

  // 3) 出牌阶段：走 guandan-rl HTTP 决策
  levelOfHand = game.level;
  const payload = gameToPayload(game, seat);
  if (!payload) return withFallback(v2Decide(game, seat, tier, styleKnobs), 'payload');

  // 熔断检查：连续失败达到阈值后直接快速回退 v2，不再干等 6s 超时
  //（半开探测请求仍会放行，成功即自动复位；GD_V3_FUSE=0 关闭此机制）
  if (fuseOpen()) {
    // 观测标记（2026-12-18）：仅标注"本次走了熔断回退"，供平台层落库；不改决策动作本身。
    return withFallback(v2Decide(game, seat, tier, styleKnobs), 'fuse', { v3FuseOpens: fuse.opens });
  }

  let result = null;
  try {
    result = syncDecide(payload);
  } catch {
    result = null;
  }
  // 传输结果记账：拿到合法响应结构（含 move 字段）= 成功；null/畸形 = 失败。
  // 注意：sanitizeMove 的规则性拒绝不算失败（见熔断器头注释）。
  fuseRecord(!!(result && result.move));

  if (result && result.move) {
    const reject = {};
    const mv = sanitizeMove(game, seat, result.move, reject);
    if (mv) return postprocessL0(game, seat, mv); // 合法动作（play/pass）+ C1 可选复评
    // 非法动作（规则差异 2 等）→ 回退 v2；rejectKind 纯观测
    return withFallback(v2Decide(game, seat, tier, styleKnobs), 'sanitize', { v3SanitizeReject: reject.kind || 'unknown' });
  }

  // 4) HTTP 失败/超时 → 回退 v2（兜底）
  return withFallback(v2Decide(game, seat, tier, styleKnobs), 'transport');
}

// 贡还阶段专用口：GD_V3_TRIBUTE_REUSE=0 返回 null → ws.js / arena_core.mjs 走内置 aiTributeCard；
// 默认开时仅还贡复用共享策略（进贡恒 null，由规则强制交最大牌）。
export function decideTribute(game, seat) {
  return resolveV3TributeReuse() ? decideTributeFor(game, seat, true) : null;
}

// ── 纯函数测试出口（A3 · 零行为变化）──────────────────────────────────
// 仅暴露无副作用的序列化/规则适配/HTTP 桥接入口，供 v3.test.js 在不启动 Python
// 服务、不留 worker 常驻的前提下做单元级验证。生产 decide() 仍调用同一批函数。
export { cardToType, typeToCards, gameToPayload, sanitizeMove, syncDecide, levelToInt };
// 熔断器状态/常量导出：仅供测试观察与重置（不进生产决策路径）
// fuseSnapshot 为只读观测出口，供平台层 health / decision_context 使用。
export { fuse, FUSE_THRESHOLD, FUSE_PROBE_EVERY, fuseSnapshot };
