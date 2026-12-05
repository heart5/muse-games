// 掼蛋对局状态机
import { buildDeck, RANKS, naturalValue, cardValue } from './rules.js';
import { identify, canBeat } from './identify.js';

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
  const lv = game.level;

  if (t.kind === 'tribute') {
    // 进贡是强制行为：必须交手里最大的牌（红桃级牌除外），进贡方没有选择权。
    // 口径（2026-12-03 用户确认）：王 > 级牌 > A > K > ... > 2，红桃级牌本身不可贡。
    // 同点数的多张牌任选其一不影响结果，故只校验「点数等于最大值」。
    if (card.suit === '♥' && String(card.rank) === String(lv)) {
      return { ok: false, error: '红桃级牌不能进贡' };
    }
    const must = pickTributeCard(hand, lv);
    if (must && String(must.rank) !== String(card.rank)) {
      return { ok: false, error: `进贡必须交最大的牌（${must.rank}）` };
    }
  } else {
    // 还贡：不大于 10，不含王、不含级牌（统一口径，2026-12-03 用户确认）
    if (card.isJoker) return { ok: false, error: '王不能还贡' };
    if (String(card.rank) === String(lv)) return { ok: false, error: '级牌不能还贡' };
    if (naturalValue(card) > 10) {
      // 整手没有 ≤10 的牌时（实测几乎不可能，但必须能走完流程）：
      // 只允许还「最小的那一张」，避免死锁
      const lvStr = String(lv);
      const legalPool = hand.filter(
        (c) => !c.isJoker && String(c.rank) !== lvStr && naturalValue(c) <= 10
      );
      if (legalPool.length > 0) return { ok: false, error: '还贡的牌不能大于 10' };
      const smallest = hand
        .filter((c) => !c.isJoker && String(c.rank) !== lvStr)
        .sort((a, b) => naturalValue(a) - naturalValue(b))[0];
      if (!smallest || smallest.id !== card.id) {
        return { ok: false, error: '无 ≤10 的牌可还，须还手中最小的非级牌' };
      }
    }
  }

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

  if (t.kind === 'tribute') {
    // 下一小步：受贡方还贡
    t.kind = 'return';
    t.from = t.to;
    t.to = seat;
    t.given = card;
    return { ok: true, done: false };
  }

  // 一个进贡对完成，推进到下一对或开局
  t.index += 1;
  if (t.index < t.pairs.length) {
    t.kind = 'tribute';
    t.from = t.pairs[t.index][0];
    t.to = t.pairs[t.index][1];
    t.given = null;
    return { ok: true, done: false };
  }

  game.tributeTask = null;
  game.phase = PHASE.PLAYING;
  game.currentSeat = t.pairs[0][0];   // 进贡方先出
  return { ok: true, done: true };
}

// 还贡兜底：优先最小的 ≤10 非级牌；整手无 ≤10 时还最小非级牌（与 submitTribute 校验一致）
function pickReturnCard(hand, level) {
  const lv = String(level);
  const eligible = hand.filter(
    (c) => !c.isJoker && String(c.rank) !== lv && naturalValue(c) <= 10
  );
  if (eligible.length) {
    return eligible.slice().sort((a, b) => naturalValue(a) - naturalValue(b))[0];
  }
  const nonLevel = hand.filter((c) => !c.isJoker && String(c.rank) !== lv);
  if (nonLevel.length) {
    return nonLevel.slice().sort((a, b) => naturalValue(a) - naturalValue(b))[0];
  }
  // 极端：只剩王/级牌（正常规则下不可能，保证流程不死锁）
  return hand.slice().sort((a, b) => naturalValue(a) - naturalValue(b))[0] || null;
}

// 找最大的进贡牌（红桃级牌除外）
export function pickTributeCard(hand, level) {
  // 进贡强制交最大牌：红桃级牌（逢人配）不可贡，其余按 cardValue 取最大。
  // 口径：大王1000 > 小王900 > 级牌800 > A14..2
  const candidates = hand.filter((c) => !(c.suit === '♥' && String(c.rank) === String(level)));
  if (candidates.length === 0) return null;
  return candidates.slice().sort((a, b) => cardValue(b, level) - cardValue(a, level))[0];
}

// AI 自动选：进贡用最大牌，还贡用最小合规牌
export function aiTributeCard(game, seat) {
  const t = game.tributeTask;
  if (!t || t.from !== seat) return null;
  const hand = game.hands[seat] || [];
  if (t.kind === 'tribute') return pickTributeCard(hand, game.level);
  return pickReturnCard(hand, game.level); // 与 submitTribute 校验一致，避免回执失败
}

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
  const handIds = new Set(game.hands[seat].map((c) => c.id));
  if (!cards.every((c) => handIds.has(c.id))) return { ok: false, error: '手牌里没有这张' };
  if (new Set(cards.map((c) => c.id)).size !== cards.length) return { ok: false, error: '有重复的牌' };

  const info = identify(cards, game.level);
  if (!info) return { ok: false, error: '不是合法牌型' };
  const prevInfo = game.lastPlay ? game.lastPlay.info : null;
  if (prevInfo && !canBeat(info, prevInfo)) {
    return { ok: false, error: '管不上这手牌' };
  }

  // 执行
  game.hands[seat] = game.hands[seat].filter((c) => !cards.some((x) => x.id === c.id));
  game.seatPlays = game.seatPlays || {};
  game.seatPlays[seat] = { cards, info };
  game.lastPlay = { seat, cards, info };
  game.lastPlaySeat = seat;
  game.responders = new Set(); // 新牌型，重新计响应
  game.history.push({ seat, action: 'play', cards, info, seq: game.history.length });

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
