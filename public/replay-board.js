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
  return `<div class="${cls}">${mark}<span class="m-rk ${String(card.rank).length > 1 ? 'w2' : ''}">${card.rank}</span><span class="m-suit">${card.suit}</span></div>`;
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

    const parts = ['<div class="rb-grid">'];
    for (const { seat, pos } of LAYOUT) {
      const s = board.seats[seat];
      if (!s) continue;
      const hand = s.hands?.[step] || [];
      const active = state.actions?.[step - 1]?.seat === seat ? ' active' : '';
      const exp = expandedSeats.has(seat) ? ' expanded' : '';

      parts.push(`<div class="rb-card ${pos}${active}${exp}" data-seat="${seat}">`);
      parts.push(`<div class="rb-name">${s.name}${s.finishRank ? ` <span class="rb-rank">第${s.finishRank}名</span>` : ''}</div>`);
      parts.push(`<div class="rb-count"><b>${hand.length}</b> 张 <span class="rb-hint">${expandedSeats.has(seat) ? '收起 ▲' : '看牌 ▼'}</span></div>`);

      // 展开态才平铺全部手牌（横向滚动），默认不摆牌，避免四家同时铺开互相覆盖
      if (expandedSeats.has(seat)) {
        parts.push('<div class="rb-hand">');
        for (const c of hand) parts.push(mini(c, level));
        if (!hand.length) parts.push('<span class="rb-empty">（无牌）</span>');
        parts.push('</div>');
      }

      // 本步出牌由下方「台面」统一显示，卡片内不再重复
      parts.push('</div>');
    }
    parts.push('</div>');
    // 台面：本轮各家的出牌全都保留（像真实牌桌），直到有人领出新一轮才清空
    const tableNow = board.table?.[step] || [];
    parts.push('<div class="rb-table-plays">');
    if (tableNow.length) {
      for (const e of tableNow) {
        parts.push('<div class="rb-tp">');
        parts.push(`<span class="rb-tp-name">${e.name}</span>`);
        if (e.kind === 'pass' || !e.cards?.length) {
          parts.push('<span class="rb-pass">不要</span>');
        } else {
          for (const c of e.cards) parts.push(mini(c, level));
        }
        parts.push('</div>');
      }
    } else {
      parts.push('<div class="rb-tp rb-tp-empty">本轮尚无出牌</div>');
    }
    parts.push('</div>');
    parts.push(`<div class="rb-meta">级牌：${level} · 首出：${board.seats[board.dealer]?.name || '玩家' + board.dealer} · 第 ${step}/${board.total} 步${playing ? ' · 播放中' : ''}</div>`);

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

// 脚本位于 body 末尾，DOM 已就绪；兼容 DOMContentLoaded 之前被解析的情况
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initReplayBoard);
} else {
  initReplayBoard();
}
