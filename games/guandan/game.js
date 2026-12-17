// 掼蛋对局状态机
import { buildDeck } from './rules.js';
import { identify, canBeat } from './identify.js';
// P1-2：贡还逻辑全部上移 L0，game.js 只保留状态容器与流程调度。
import { validateTribute, advanceTributeTask } from './tribute.js';

// mulberry32 可复现随机
export function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export const PHASE = {
  TRIBUTE: 'tribute',     // 进贡还贡
  PLAYING: 'playing',
  FINISHED: 'finished',
};

const SEAT_NAMES = ['东', '南', '西', '北'];

/**
 * 创建一局
 * @param {object} opts
 * @param {number} opts.seed 随机种子（可复现）
 * @param {string} opts.level 当前级牌点数（如 '2'）
 * @param {number} opts.dealerSeat 首局先出者（一般 0 东家）
 * @param {Array} opts.players [{seat, userId, name, isAI, style}]
 */
export function createGame({ seed, level = '2', dealerSeat = 0, players, lastResult = null }) {
  const rng = makeRng(seed ?? Date.now());
  const deck = shuffle(buildDeck(), rng);
  const hands = [[], [], [], []];
  for (let i = 0; i < deck.length; i++) hands[i % 4].push(deck[i]);

  const game = {
    seed,
    level,
    hands,
    discard: [],            // 已打出的牌（本轮）
    lastPlay: null,         // { seat, cards, info }
    lastPlaySeat: null,
    passCount: 0,
    currentSeat: dealerSeat,
    finished: [],           // 出完的先后顺序，[seat,...]
    finishRank: {},         // seat -> 名次 1..4
    history: [],            // 全部动作，用于复盘
    seatPlays: {},          // seat -> {cards, info} | {passed:true}，本圈每人的动作
    responders: new Set(),  // 当前 lastPlay 已响应过的座位
    phase: PHASE.TRIBUTE,
    tribute: [],
    players: players.map((p) => ({
      seat: p.seat,
      userId: p.userId || null,
      name: p.name || SEAT_NAMES[p.seat],
      isAI: !!p.isAI,
      style: p.style || null,
      // 档位必须透传：调用方（对打台/自对打/线上）都用它决定 AI 强度。
      // 曾经漏掉这两个字段，导致 game.players[seat].tier 恒为 undefined，
      // 所有测试对局实际都在跑 2 档兜底值。
      tier: p.tier ?? null,
      aiTier: p.aiTier ?? null,
    })),
    startedAt: new Date().toISOString(),
  };

  // 首局直接开局；后续局先建立进贡任务队列，由玩家逐步完成
  game.tributeLog = [];       // [{type,from,to,card}] 已完成的动作，供展示
  game.tributeTask = null;    // {kind:'tribute'|'return', from, to, pairs:[...], index}
  if (lastResult) {
    beginTribute(game, lastResult, dealerSeat);
  } else {
    game.phase = PHASE.PLAYING;
    game.currentSeat = dealerSeat;
  }
  return game;
}

// 进贡：末游向头游进贡最大的牌（红桃级牌除外）
// 建立任务队列，不在这里自动完成——由玩家逐步选牌（AI 由服务端代选）。
function beginTribute(game, lastResult, dealerSeat) {
  game.tributeLog = [];
  game.tributeTask = null;
  game.phase = PHASE.TRIBUTE;

  const ranks = lastResult.ranks || {};
  const byRank = {};
  for (const k of Object.keys(ranks)) byRank[Number(ranks[k])] = Number(k);
  const first = byRank[1];
  const second = byRank[2];
  const third = byRank[3];
  const last = byRank[4];
  if (first === undefined || last === undefined) {
    game.phase = PHASE.PLAYING;
    game.currentSeat = dealerSeat;
    return;
  }

  // 双下：头游与二游是队友（包揽前两名）
  const isDoubleDown = second !== undefined && second === (first + 2) % 4;
  const givers = isDoubleDown && third !== undefined ? [last, third] : [last];

  // 抗贡：进贡方合计两张大王
  const bigKings = givers.reduce(
    (acc, seat) => acc + (game.hands[seat] || []).filter((c) => c.isJoker && c.isBig).length,
    0
  );
  if (bigKings >= 2) {
    game.tributeLog = [{ type: 'anti_tribute', seats: givers, message: '抗贡成功，头游先出' }];
    game.history.push({ seat: givers[0], action: 'anti_tribute', seats: givers, seq: game.history.length });
    game.phase = PHASE.PLAYING;
    game.currentSeat = first;
    return;
  }

  // 进贡对：单下 [末游→头游]，双下 [末游→头游, 三游→二游]
  const pairs = isDoubleDown && third !== undefined
    ? [[last, first], [third, second]]
    : [[last, first]];

  game.tributeTask = {
    pairs,
    index: 0,
    kind: 'tribute',   // 'tribute' | 'return'
    from: pairs[0][0],
    to: pairs[0][1],
    given: null,       // 刚进贡的牌，还贡时展示
  };
}

/**
 * 提交进贡/还贡的选牌。
 * @returns {{ok:boolean, error?:string, done?:boolean}}
 */
export function submitTribute(game, seat, cardId) {
  if (game.phase !== PHASE.TRIBUTE) return { ok: false, error: '当前不是进贡阶段' };
  const t = game.tributeTask;
  if (!t) return { ok: false, error: '没有进贡任务' };
  if (seat !== t.from) return { ok: false, error: `现在轮到${'东南西北'[t.from]}家${t.kind === 'tribute' ? '进贡' : '还贡'}` };

  const hand = game.hands[seat];
  const idx = hand.findIndex((c) => c.id === cardId);
  if (idx < 0) return { ok: false, error: '你没有这张牌' };
  const card = hand[idx];

  // 规则校验统一走 L0（P1-2 贡还上移）
  // B5（2026-12-15）：还贡需把「所收贡牌」t.given 透传给校验，补齐
  // 「还贡必须小于贡牌」的缺口（旧调用漏传，导致同点/更大牌可还）。
  const check = validateTribute(game, seat, card, t.kind, hand, t.given);
  if (!check.ok) return check;

  // 转移牌
  game.hands[seat].splice(idx, 1);
  game.hands[t.to].push(card);
  game.tributeLog.push({
    type: t.kind, from: t.from, to: t.to, card,
  });
  // 落历史：回放靠 from/to + 牌 id 才能还原这次换牌
  game.history.push({
    seat: t.from, action: t.kind, cards: [card], from: t.from, to: t.to,
    seq: game.history.length,
  });

  // 任务推进统一走 L0（P1-2 贡还上移）
  const adv = advanceTributeTask(game, t, seat, card);
  return { ok: true, done: adv.done };
}

// P1-2：贡还选牌全部上移 L0，game.js 保留同名导出以兼容现有调用方。
export { pickTributeCard, pickReturnCard, aiTributeCard } from './tribute.js';

/**
 * 出牌
 * @returns {{ok: boolean, error?: string}}
 */
export function play(game, seat, cards, action = 'play') {
  if (game.phase !== PHASE.PLAYING) return { ok: false, error: '不在出牌阶段' };
  if (game.currentSeat !== seat) return { ok: false, error: '没轮到你' };
  if (game.finishRank[seat]) return { ok: false, error: '你已出完' };

  if (action === 'pass') {
    // 领出不能过
    if (!game.lastPlay || game.lastPlaySeat === seat) {
      return { ok: false, error: '你是领出方，不能过' };
    }
    game.seatPlays = game.seatPlays || {};
    game.seatPlays[seat] = { passed: true };
    game.responders = game.responders || new Set();
    game.responders.add(seat);
    game.history.push({ seat, action: 'pass', seq: game.history.length });
    advanceSeat(game);
    return { ok: true };
  }

  if (!Array.isArray(cards) || cards.length === 0) return { ok: false, error: '未选择牌' };
  if (new Set(cards.map((c) => c.id)).size !== cards.length) return { ok: false, error: '有重复的牌' };
  // B6（2026-12-15）：只用 id 校验在手中，但牌面（rank/suit/isJoker）一律从
  // game.hands[seat] 回查真实牌对象。旧实现把客户端传来的 cards 对象直接送进
  // identify/lastPlay/history，客户端可用真 id + 伪造牌面作弊并污染回放数据。
  // 按 id 建索引，一次性回查；任何 id 不在手里即拒绝。
  const handById = new Map(game.hands[seat].map((c) => [c.id, c]));
  if (!cards.every((c) => handById.has(c.id))) return { ok: false, error: '手牌里没有这张' };
  const realCards = cards.map((c) => handById.get(c.id));

  let info = identify(realCards, game.level);
  if (!info) return { ok: false, error: '不是合法牌型' };
  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  if (prevInfo && !canBeat(info, prevInfo)) {
    // 歧义牌型（如 88 99 + 2 百搭 = 778899 三连对 或 888999 钢板）：
    // identify 主牌型按惯例判三连对，但若某个候选牌型能压过上一手，按该候选成立。
    // 找到后替换 info，使 lastPlay/history/桌心提示都按实际生效的牌型记录。
    const alt = (info.alts || []).find((a) => canBeat(a, prevInfo));
    if (alt) info = alt;
    else return { ok: false, error: '管不上这手牌' };
  }

  // 执行（lastPlay/history/seatPlays 一律存真实牌对象）
  const playedIds = new Set(realCards.map((c) => c.id));
  game.hands[seat] = game.hands[seat].filter((c) => !playedIds.has(c.id));
  game.seatPlays = game.seatPlays || {};
  game.seatPlays[seat] = { cards: realCards, info };
  game.lastPlay = { seat, cards: realCards, info };
  game.lastPlaySeat = seat;
  game.responders = new Set(); // 新牌型，重新计响应
  game.history.push({ seat, action: 'play', cards: realCards, info, seq: game.history.length });

  if (game.hands[seat].length === 0 && !game.finishRank[seat]) {
    game.finished.push(seat);
    game.finishRank[seat] = game.finished.length;
    game.history.push({ seat, action: 'finish', rank: game.finished.length, seq: game.history.length });
  }

  // 判断是否结束
  if (game.finished.length >= 3) {
    // 剩下一家自动第四
    const remain = [0, 1, 2, 3].find((s) => !game.finishRank[s]);
    if (remain !== undefined) {
      game.finished.push(remain);
      game.finishRank[remain] = 4;
    }
    game.phase = PHASE.FINISHED;
    game.endedAt = new Date().toISOString();
    game.result = computeResult(game);
    return { ok: true, finished: true };
  }

  advanceSeat(game, seat);
  return { ok: true };
}

function advanceSeat(game, fromSeat) {
  const from = fromSeat ?? game.currentSeat;

  // 找下一个还没出完的座位（逆时针 = seat+1）
  let next = from;
  for (let i = 0; i < 4; i++) {
    next = (next + 1) % 4;
    if (!game.finishRank[next]) break;
  }

  // 判断一圈是否走完：所有仍在局中、且不是最后出牌者的座位，都已响应
  if (game.lastPlay) {
    const playSeat = game.lastPlaySeat;
    const active = [0, 1, 2, 3].filter((s) => !game.finishRank[s]);
    const others = active.filter((s) => s !== playSeat);
    const responders = game.responders || new Set();
    const allResponded = others.every((s) => responders.has(s));

    if (allResponded) {
      game.lastPlay = null;
      game.lastPlaySeat = null;
      game.seatPlays = {};
      game.responders = new Set();
      // 出牌者已出完 → 队友接风；否则本人重新领出
      let leader = playSeat;
      if (game.finishRank[playSeat]) {
        const partner = (playSeat + 2) % 4;
        if (!game.finishRank[partner]) leader = partner;
        else leader = next;
      }
      game.currentSeat = leader;
      return;
    }
  }

  game.currentSeat = next;
}

function computeResult(game) {
  const ranks = {};
  for (const [seat, rank] of Object.entries(game.finishRank)) ranks[seat] = rank;
  const first = Number(Object.keys(ranks).find((s) => ranks[s] === 1));
  const second = Number(Object.keys(ranks).find((s) => ranks[s] === 2));
  // 头游和队友名次决定升级张数
  const partnerSeat = (first + 2) % 4;
  const partnerRank = ranks[partnerSeat];
  let up = 1;
  if (partnerRank === 2) up = 3;
  else if (partnerRank === 3) up = 2;
  else up = 1;
  return { ranks, winnerSeat: first, partnerSeat, partnerRank, up };
}
