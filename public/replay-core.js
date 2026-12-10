// 与 games/guandan/game.js / rules.js 同源逻辑的浏览器轻量版，仅用于复盘展示。
// 纯逻辑、无 DOM；根据 seed 重建初始牌堆并逐步重放 actions，产出每一步四家的手牌快照。

const RANKS = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
const SUITS = ['♠', '♥', '♣', '♦'];

function parsePayload(payload) {
  if (typeof payload === 'string') {
    try { return JSON.parse(payload || '{}') || {}; } catch { return {}; }
  }
  return payload || {};
}

// 11/12/13/14 -> J/Q/K/A，其余返回数字字符串
function levelRank(v) {
  if (v === 11) return 'J';
  if (v === 12) return 'Q';
  if (v === 13) return 'K';
  if (v === 14) return 'A';
  return String(v);
}

// 复盘 inference：级牌的 info.power === LEVEL_CARD_VALUE(800，见 evaluation.js:34)
function inferLevel(acts) {
  const candidates = new Set();
  for (const a of acts) {
    const p = parsePayload(a.payload);
    if (p.info?.power === 800 && Array.isArray(p.cards) && p.cards.length) {
      const raw = String(p.cards[0]);
      const m = raw.match(/^[♠♥♣♦王]?(.+?)_\d+$/);
      if (m) candidates.add(m[1]);
    }
  }
  return candidates.size === 1 ? [...candidates][0] : null;
}

function inferDealer(acts) {
  const tribute = acts.find((a) => a.action === 'tribute');
  if (tribute) {
    const p = parsePayload(tribute.payload);
    if (p.from != null) return p.from;
  }
  const firstPlay = acts.find((a) => a.action === 'play');
  return firstPlay ? firstPlay.seat : 0;
}

function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildDeck() {
  const deck = [];
  for (let d = 0; d < 2; d++) {
    deck.push({ id: `joker_big_${d}`, rank: '大', suit: '王', isJoker: true, isBig: true });
    deck.push({ id: `joker_small_${d}`, rank: '小', suit: '王', isJoker: true, isBig: false });
    for (const r of RANKS) {
      for (const s of SUITS) {
        deck.push({ id: `${s}${r}_${d}`, rank: r, suit: s, isJoker: false });
      }
    }
  }
  return deck;
}

export function buildBoard({ match, players = [], actions = [] } = {}) {
  try {
    if (!match || typeof match !== 'object') return { error: '对局数据缺失，无法复盘。' };
    const acts = Array.isArray(actions) ? actions : [];
    const ps = Array.isArray(players) ? players : [];

    const level = inferLevel(acts) || levelRank(match.level_start ?? 2) || '2';
    const dealer = inferDealer(acts);

    // 用 seed 重建初始牌堆与发牌（与 game.js 一致）
    const rng = makeRng(Number(match.seed) || 0);
    const deck = shuffle(buildDeck(), rng);
    const hands = [[], [], [], []];
    for (let i = 0; i < deck.length; i++) hands[i % 4].push(deck[i]);

    const seats = [0, 1, 2, 3].map((s) => {
      const pl = ps.find((p) => p.seat === s);
      return {
        seat: s,
        name: pl?.display_name || `玩家${s}`,
        finishRank: pl?.finish_rank || null,
        hands: [hands[s].slice()],
        plays: [],
      };
    });

    const findCard = (id) => deck.find((c) => c.id === id);
    const removeFromHand = (seat, id) => {
      const idx = hands[seat].findIndex((c) => c.id === id);
      if (idx >= 0) return hands[seat].splice(idx, 1)[0];
      return null; // 找不到则忽略，不报错
    };

    let lastSeat = null;

    // 台面快照：table[i] 存「第 i 步时台面上应显示的出牌」。
    // 一轮内（从领出直到有人领出新牌）各家出的牌都保留；新一轮领出时清空重来。
    // 每项 { seat, name, kind, cards, isLead }
    const table = [];          // table[step] = 数组
    let roundEntries = [];     // 当前轮已出的牌（按出牌顺序）
    let roundNo = 0;           // 轮次号：每次有人领出 +1
    let roundBest = null;      // 本轮当前最大牌（{ seat, name, cards, info }）

    for (let i = 0; i < acts.length; i++) {
      const a = acts[i] || {};
      const p = parsePayload(a.payload);
      const seat = Number(a.seat) || 0;

      switch (a.action) {
        case 'play': {
          const ids = Array.isArray(p.cards) ? p.cards : [];
          const cards = [];
          for (const id of ids) {
            const c = removeFromHand(seat, id);
            if (c) cards.push(c);
          }
          const isLead = lastSeat === null || lastSeat === seat;
          seats[seat].plays.push({ step: i + 1, cards, kind: 'play', isLead });
          if (isLead) {
            // 领出新牌 → 上一轮结束，清台、轮次 +1
            roundEntries = [];
            roundNo++;
            roundBest = null;
          }
          roundEntries.push({ seat, name: seats[seat].name, kind: 'play', cards, isLead, step: i + 1 });
          roundBest = { seat, name: seats[seat].name, cards, info: p.info || null, step: i + 1 };
          lastSeat = seat;
          break;
        }
        case 'pass': {
          seats[seat].plays.push({ step: i + 1, cards: [], kind: 'pass', isLead: false });
          // 过牌的记录也进本轮（台面上显示「不要」），但不重复压已有出牌
          roundEntries.push({ seat, name: seats[seat].name, kind: 'pass', cards: [], isLead: false, step: i + 1 });
          lastSeat = seat;
          break;
        }
        case 'tribute':
        case 'return': {
          const id = p.cards?.[0];
          const from = Number(p.from);
          const to = Number(p.to);
          if (id != null && Number.isInteger(from) && from >= 0 && from <= 3 &&
              Number.isInteger(to) && to >= 0 && to <= 3) {
            const c = removeFromHand(from, id);
            if (c) hands[to].push(c);
          }
          // 进贡/还贡不改变 lastSeat（首出仍按 play/pass 判定）
          break;
        }
        default:
          // anti_tribute / lead / finish 等：不改手牌
          break;
      }

      // 每步结束后记录全部四家的手牌快照 + 当前台面
      for (let s = 0; s < 4; s++) seats[s].hands.push(hands[s].slice());
      // 台面按座位固定成 4 个槽（顺序恒定，不因谁出牌而变位）；
      // 本轮同一座位以它最近一次动作为准（出牌或「不要」）。
      const perSeat = new Map();
      for (const e of roundEntries) perSeat.set(e.seat, e);
      const slots = [0, 1, 2, 3].map((s) => perSeat.get(s) || null);
      table.push({ slots, roundNo, best: roundBest });
    }

    // 未用的 findCard 保持对牌对象来源的显式说明（cards 取自重建牌堆对象）
    void findCard;

    // 手牌按打牌习惯排序（与牌桌 app.js 的 groupHand/cardSortVal 同规则）：
    // 牌力降序（大牌在左），同点数按花色 ♠♥♣♦，红桃百搭置顶。
    const sortedHands = seats.map((s) => ({
      ...s,
      hands: s.hands.map((h) => sortCards(h, level)),
    }));

    return { seats: sortedHands, total: acts.length, level, dealer, table };
  } catch (e) {
    return { error: `复盘数据重建失败：${e?.message || e}` };
  }
}

/* 牌力排序（与 app.js cardSortVal / suitSortVal 同源规则，浏览器轻量版） */
const SUIT_ORDER = { '♠': 0, '♥': 1, '♣': 2, '♦': 3 };
function cardSortVal(c, level) {
  if (c.isJoker) return c.isBig ? 1000 : 900;
  if (String(c.rank) === String(level)) return 800;
  return '23456789'.indexOf(c.rank) >= 0 ? +c.rank : ['10', 'J', 'Q', 'K', 'A'].indexOf(c.rank) + 10;
}
function suitSortVal(c, level) {
  if (c.isJoker) return c.isBig ? 5 : 4;                                  // 王同档，大王在上
  if (c.suit === '♥' && String(c.rank) === String(level)) return 9;        // 红桃百搭置顶
  return SUIT_ORDER[c.suit] ?? 0;
}
function sortCards(hand, level) {
  return [...hand].sort((a, b) =>
    cardSortVal(b, level) - cardSortVal(a, level) || suitSortVal(a, level) - suitSortVal(b, level));
}
