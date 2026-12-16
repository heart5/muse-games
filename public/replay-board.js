// 复盘棋盘渲染：读 app.js 挂好的 window.__replayBoard / __replayBridge。
// 手机竖屏布局：2×2 四家卡片，默认只显示「剩 N 张」，点卡片展开该家手牌。
// （四家 108 张牌在 360px 竖屏同时平铺必然互相覆盖，故改为按需展开。）

// 2×2 网格顺序：上左=对家(2)、上右=下家(1)、下左=上家(3)、下右=自己(0)
const LAYOUT = [
  { seat: 2, pos: 'tl' },
  { seat: 1, pos: 'tr' },
  { seat: 3, pos: 'bl' },
  { seat: 0, pos: 'br' },
];
const expandedSeats = new Set(); // 记住哪些座位处于展开态（render 重建 DOM 后恢复）

// J：本模块用 innerHTML 渲染复盘 HTML，所有服务端文本（昵称/牌型名/分析标签）
// 进入模板前统一过 esc()，与 app.js 同源、可审计。
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// 逐手多维分析（浏览器版纯函数）：openReplay 动态加载后挂到这里。
let analyzeTurn = null;
export function setAnalyzer(fn) { analyzeTurn = typeof fn === 'function' ? fn : null; }

// 用初始手牌重建牌 id→对象 索引（复盘树里每一步手牌都来自同一副重建牌堆）。
function buildById(board) {
  const m = new Map();
  for (const s of board.seats || []) {
    const first = s.hands?.[0] || [];
    for (const c of first) m.set(c.id, c);
  }
  return m;
}

// 把落库的 decision_context 还原成 analyzeTurn 需要的 ctx。
// 老对局没有该字段 → 返回 null（此步不显示分析卡，回放本身不受影响）。
function buildTurnCtx(action, index, byId, board) {
  const raw = action.decision_context;
  if (!raw) return null;
  let packed;
  try { packed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch { return null; }
  if (!packed || packed.seq === undefined || packed.seat === undefined) return null;
  const get = (id) => byId.get(id) || { id };
  return {
    seq: packed.seq, seat: packed.seat, action: packed.action,
    cardIds: packed.cardIds || [],
    cards: (packed.cardIds || []).map(get),
    info: packed.info || null,
    prevInfo: packed.prevInfo || null,
    prevSeat: packed.prevSeat ?? null,
    isLead: !!packed.isLead,
    handBefore: (packed.handIds || []).map(get),
    handsLeft: packed.handsLeft || [0, 0, 0, 0],
    level: packed.level ?? board.level,
    partnerSeat: packed.partnerSeat ?? ((packed.seat + 2) % 4),
    isHuman: !!packed.isHuman,
    suggestion: packed.suggestion || null,
    phase: packed.phase || 'playing',
    meta: packed.meta || {},
    at: packed.at || null,
  };
}

// 渲染第 step 步的分析卡（仅 play/pass 且 analyzer 已加载且有上下文时）。
function analysisHtml(step, board, byId) {
  if (!analyzeTurn || !board || !Array.isArray(board.seats)) return '';
  const action = (window.__replayBridge?.getState?.().actions || [])[step - 1];
  if (!action || (action.action !== 'play' && action.action !== 'pass')) return '';
  const ctx = buildTurnCtx(action, step - 1, byId, board);
  if (!ctx) return '';
  let res;
  try { res = analyzeTurn(ctx); } catch { return ''; }
  if (!res) return '';
  const tone = (s) => (s === 'warn' ? 'aw' : s === 'good' ? 'ag' : 'ai');
  const tagHtml = (res.tags || []).map((t) =>
    `<span class="atag ${esc(tone(t.severity))}" title="${esc(t.reason || '')}">${esc(t.label)}</span>`
  ).join('');
  const sug = ctx.suggestion
    ? `<span class="asug">建议：${ctx.suggestion.action === 'pass' ? '不要' : esc((ctx.suggestion.cardIds || []).join(' '))}</span>`
    : '';
  const notes = (res.notes || []).map((n) => `<span class="anote">${esc(n)}</span>`).join('');
  return `<div class="rb-analysis"><span class="asum">${esc(res.summary)}</span>${sug}${tagHtml}${notes}</div>`;
}

// 出牌槽排序：slot.cards 是原始点选/引擎顺序，直接画会散乱。
// 规则与 replay-core.js / app.js 的牌力降序（点数从大到小、同点数按花色）一致，
// 仅用于出牌槽展示，不改手牌/摊牌等共享规则。
const SUIT_ORDER = { '♠': 0, '♥': 1, '♣': 2, '♦': 3 };
function cardSortVal(c, level) {
  if (c.isJoker) return c.isBig ? 1000 : 900;
  if (String(c.rank) === String(level)) return 800;
  return '23456789'.indexOf(c.rank) >= 0 ? +c.rank : ['10', 'J', 'Q', 'K', 'A'].indexOf(c.rank) + 10;
}
function suitSortVal(c, level) {
  if (c.isJoker) return c.isBig ? 5 : 4;
  if (c.suit === '♥' && String(c.rank) === String(level)) return 9;
  return SUIT_ORDER[c.suit] ?? 0;
}
function sortCards(hand, level) {
  return [...hand].sort((a, b) =>
    cardSortVal(b, level) - cardSortVal(a, level) || suitSortVal(a, level) - suitSortVal(b, level));
}

function mini(card, level) {
  if (card.isJoker) {
    const big = card.isBig ? 'big' : 'small';
    return `<div class="mini joker ${big}"><span class="m-logo"></span><span class="m-jlabel">${card.isBig ? '大王' : '小王'}</span></div>`;
  }
  const red = card.suit === '♥' || card.suit === '♦';
  const isLevel = String(card.rank) === String(level);
  const isWild = isLevel && card.suit === '♥';
  const cls = ['mini', red ? 'red' : '', isLevel ? 'level' : '', isWild ? 'wild' : ''].filter(Boolean).join(' ');
  const mark = isLevel ? `<span class="m-lvmark">${isWild ? '百搭' : '级'}</span>` : '';
  return `<div class="${cls}">${mark}<span class="m-rk ${String(card.rank).length > 1 ? 'w2' : ''}">${esc(card.rank)}</span><span class="m-suit">${esc(card.suit)}</span></div>`;
}

export function initReplayBoard() {
  const board = window.__replayBoard;
  if (!board || board.error || !Array.isArray(board.seats)) return;

  const root = document.getElementById('replay-board');
  if (!root) return;

  const render = () => {
    const state = window.__replayBridge?.getState?.() || {};
    const step = Math.max(0, Math.min(Number(state.step) || 0, board.total || 0));
    const level = board.level;
    const playing = !!state.playing;

    // 台面数据：slots 按座位固定（0/1/2/3 顺序恒定），best 是当前最大牌
    const tb = board.table?.[step] || { slots: [null, null, null, null], roundNo: 0, best: null };
    const slots = tb.slots || [null, null, null, null];

    // 轮次条：第 N 轮 + 当前最大牌型，放在牌桌顶部
    const bestTxt = tb.best && tb.best.cards?.length
      ? `${esc(tb.best.name)} 的 ${tb.best.cards.map((c) => (c.isJoker ? (c.isBig ? '大王' : '小王') : esc(c.rank))).join('')}`
      : '无';
    const parts = [
      `<div class="rb-round">第 <b>${tb.roundNo || 0}</b> 轮 · 当前最大：<span class="rb-best">${bestTxt}</span></div>`,
      '<div class="rb-grid">',
    ];
    // 金边指示「当前该谁出牌」：第 step 步之后第一条真正出牌/过牌的动作座位。
    // 跳过 anti_tribute / tribute / return 这类开局环节（不是出牌）；
    // 原来取 actions[step-1] 是「刚出完的人」，会落后一位（用户反馈）。
    let activeSeat = null;
    for (let k = step; k < (state.actions?.length || 0); k++) {
      const act = state.actions[k];
      if (act.action === 'play' || act.action === 'pass') { activeSeat = act.seat; break; }
    }

    for (const { seat, pos } of LAYOUT) {
      const s = board.seats[seat];
      if (!s) continue;
      const hand = s.hands?.[step] || [];
      const active = activeSeat === seat ? ' active' : '';
      const exp = expandedSeats.has(seat) ? ' expanded' : '';
      const slot = slots[seat]; // 该座位本轮最近一次动作（出牌/不要），无则 null
      const done = hand.length === 0 ? ' done' : ''; // 已出完

      parts.push(`<div class="rb-card ${pos}${active}${exp}${done}" data-seat="${seat}">`);
      parts.push(`<div class="rb-name">${esc(s.name)}${s.finishRank ? ` <span class="rb-rank">第${esc(s.finishRank)}名</span>` : ''}</div>`);
      parts.push(`<div class="rb-count"><b>${hand.length}</b> 张 <span class="rb-hint">${expandedSeats.has(seat) ? '收起 ▲' : '看牌 ▼'}</span></div>`);

      // 该家面前的出牌：位置固定（本轮没动作就留空槽），一直摆到下一轮清台
      parts.push('<div class="rb-slot">');
      if (slot) {
        if (slot.kind === 'pass' || !slot.cards?.length) {
          parts.push('<span class="rb-pass">不要</span>');
        } else {
          for (const c of sortCards(slot.cards, level)) parts.push(mini(c, level));
        }
      }
      parts.push('</div>');

      // 展开态平铺全部手牌（换行，不横向滚动，窄屏也能看全）
      if (expandedSeats.has(seat)) {
        parts.push('<div class="rb-hand">');
        for (const c of hand) parts.push(mini(c, level));
        if (!hand.length) parts.push('<span class="rb-empty">（无牌）</span>');
        parts.push('</div>');
      }

      parts.push('</div>');
    }
    parts.push('</div>');
    parts.push(`<div class="rb-meta">级牌：${esc(level)} · 首出：${esc(board.seats[board.dealer]?.name || '玩家' + board.dealer)} · 第 ${step}/${board.total} 步${playing ? ' · 播放中' : ''}</div>`);
    parts.push(analysisHtml(step, board, buildById(board)));

    root.innerHTML = parts.join('');
  };

  // 点卡片切换该座位的展开态（用 Set 记住，render 重绘不丢失）
  root.onclick = (e) => {
    const card = e.target.closest('.rb-seat, .rb-card');
    if (!card) return;
    const seat = Number(card.dataset.seat);
    if (!Number.isInteger(seat)) return;
    if (expandedSeats.has(seat)) expandedSeats.delete(seat);
    else expandedSeats.add(seat);
    render();
  };

  window.replayBoardRender = render;
  render();
}

// app.js 构建好 __replayBoard 后调用此钩子重新初始化（模块脚本在页面加载时只执行一次）
window.replayBoardInit = initReplayBoard;
// app.js 动态加载浏览器版分析器后注入（失败不影响回放）
window.replayBoardSetAnalyzer = setAnalyzer;

// 脚本位于 body 末尾，DOM 已就绪；兼容 DOMContentLoaded 之前被解析的情况
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initReplayBoard);
} else {
  initReplayBoard();
}
