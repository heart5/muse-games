// 掼蛋对局状态机
import { buildDeck, RANKS } from './rules.js';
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
    })),
    startedAt: new Date().toISOString(),
  };

  // 首局先进贡阶段（无进贡则直接开局）
  if (lastResult) {
    applyTribute(game, lastResult);
  } else {
    game.phase = PHASE.PLAYING;
    game.currentSeat = dealerSeat;
  }
  return game;
}

// 进贡：末游向头游进贡最大的牌（红桃级牌除外）
function applyTribute(game, lastResult) {
  // lastResult: { ranks: {seat: 1..4}, level }
  game.tribute = [];
  game.phase = PHASE.TRIBUTE;

  // 抗贡判定：败方两家合计两张大王，则抗贡成功
  const losers = [1, 2, 3, 4].map((r) => Number(Object.keys(lastResult.ranks).find((s) => lastResult.ranks[s] === r)))
    .filter((_, i) => i > 0); // 2~4 名
  const loserBigKings = losers.reduce((acc, seat) => {
    return acc + game.hands[seat].filter((c) => c.isJoker && c.isBig).length;
  }, 0);
  if (loserBigKings >= 2) {
    game.phase = PHASE.PLAYING;
    game.tribute = [{ type: 'anti_tribute', seats: losers, message: '抗贡成功，头游先出' }];
    const first = Number(Object.keys(lastResult.ranks).find((s) => lastResult.ranks[s] === 1));
    game.currentSeat = first;
    return;
  }

  // 单下：只有末游进贡给头游
  const first = Number(Object.keys(lastResult.ranks).find((s) => lastResult.ranks[s] === 1));
  const last = Number(Object.keys(lastResult.ranks).find((s) => lastResult.ranks[s] === 4));
  if (last !== undefined && first !== undefined) {
    const card = pickTributeCard(game.hands[last], game.level);
    if (card) {
      game.hands[last] = game.hands[last].filter((c) => c.id !== card.id);
      game.hands[first].push(card);
      game.tribute.push({ type: 'tribute', from: last, to: first, card });
      game.currentSeat = last; // 末游先出（进贡后）
    }
  }
  game.phase = PHASE.PLAYING;
}

// 找最大的进贡牌（红桃级牌除外）
export function pickTributeCard(hand, level) {
  const candidates = hand.filter((c) => !(c.suit === '♥' && c.rank === level));
  if (candidates.length === 0) return null;
  return candidates.sort((a, b) => {
    const va = a.isJoker ? (a.isBig ? 1000 : 900) : a.rank === level ? 800 : RANKS.indexOf(a.rank) + 2;
    const vb = b.isJoker ? (b.isBig ? 1000 : 900) : b.rank === level ? 800 : RANKS.indexOf(b.rank) + 2;
    return vb - va;
  })[0];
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
