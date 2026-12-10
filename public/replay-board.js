// 复盘棋盘渲染：读 app.js 挂好的 window.__replayBoard / __replayBridge，
// 把每一步四家手牌与出牌画成一张全程亮牌的牌桌。

const LAYOUT = [
  { seat: 0, pos: 'bottom' }, // 下
  { seat: 2, pos: 'top' },    // 上
  { seat: 3, pos: 'left' },   // 左
  { seat: 1, pos: 'right' },  // 右
];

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

    const parts = ['<div class="rb-table">'];
    for (const { seat, pos } of LAYOUT) {
      const s = board.seats[seat];
      if (!s) continue;
      const hand = s.hands?.[step] || [];
      const play = s.plays?.find((pl) => pl.step === step);
      const active = state.actions?.[step - 1]?.seat === seat ? ' active' : '';

      parts.push(`<div class="rb-seat ${pos}${active}">`);
      parts.push(`<div class="rb-name">${s.name}${s.finishRank ? ` <span class="rb-rank">第${s.finishRank}名</span>` : ''}</div>`);

      parts.push('<div class="rb-hand">');
      for (const c of hand) parts.push(mini(c, level));
      if (!hand.length) parts.push('<span class="rb-empty">（无牌）</span>');
      parts.push('</div>');

      parts.push('<div class="rb-lastplay">');
      if (step > 0 && play) {
        if (play.kind === 'pass' || !play.cards?.length) {
          parts.push('<span class="rb-pass">不要</span>');
        } else {
          for (const c of play.cards) parts.push(mini(c, level));
        }
      }
      parts.push('</div>');
      parts.push('</div>');
    }
    parts.push('</div>');
    parts.push(`<div class="rb-meta">级牌：${level} · 首出：${board.seats[board.dealer]?.name || '玩家' + board.dealer} · 第 ${step}/${board.total} 步${playing ? ' · 播放中' : ''}</div>`);

    root.innerHTML = parts.join('');
  };

  // 点座位切换「展开/收起」手牌：事件委托绑在 root 上，render 只改 innerHTML 不影响委托
  root.onclick = (e) => {
    const seat = e.target.closest('.rb-seat');
    if (seat) seat.classList.toggle('expanded');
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
