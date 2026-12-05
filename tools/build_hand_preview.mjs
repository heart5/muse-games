// 生成手牌排布预览页：内联真实 style.css + table.css，用真实 groupHand 逻辑排版。
// 产出 /sdcard/Download/DSH-Go/hand-preview.html，用手机浏览器打开即可看。
import fs from 'node:fs';
import path from 'node:path';
import { cardValue } from '../games/guandan/evaluation.js';

const root = '/root/workspace/life/muse-games/public';
const style = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const table = fs.readFileSync(path.join(root, 'table.css'), 'utf8');

// 参考图里的那手牌（26 张，本局打 2）
const RANKS = '23456789';
const hand = [
  { rank: '小', suit: '王', isJoker: true, isBig: false },
  { rank: '大', suit: '王', isJoker: true, isBig: true },
  { rank: '2', suit: '♦' },
  { rank: 'A', suit: '♦' }, { rank: 'A', suit: '♥' }, { rank: 'A', suit: '♥' }, { rank: 'A', suit: '♠' }, { rank: 'A', suit: '♠' },
  { rank: 'K', suit: '♦' }, { rank: 'K', suit: '♣' }, { rank: 'K', suit: '♥' }, { rank: 'K', suit: '♠' },
  { rank: 'J', suit: '♦' }, { rank: 'J', suit: '♣' }, { rank: 'J', suit: '♥' }, { rank: 'J', suit: '♠' },
  { rank: '10', suit: '♥' },
  { rank: '9', suit: '♦' }, { rank: '9', suit: '♥' },
  { rank: '8', suit: '♦' }, { rank: '8', suit: '♥' }, { rank: '8', suit: '♥' }, { rank: '8', suit: '♣' },
  { rank: '7', suit: '♦' }, { rank: '7', suit: '♣' },
  { rank: '5', suit: '♣' },
];

const LEVEL = '2';

function cardSortVal(c) {
  // 王 1000/900、级牌 800：转调 L0 唯一牌力出口 evaluation.cardValue
  if (c.isJoker || String(c.rank) === LEVEL) return cardValue(c, LEVEL);
  return RANKS.indexOf(c.rank) >= 0 ? +c.rank : ['10', 'J', 'Q', 'K', 'A'].indexOf(c.rank) + 10;
}

function groupHand(h) {
  const sorted = [...h].sort((a, b) => cardSortVal(b) - cardSortVal(a));
  const groups = [];
  for (const c of sorted) {
    const key = cardSortVal(c);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.cards.push(c);
    else groups.push({ key, cards: [c] });
  }
  return groups;
}

function cardHTML(c) {
  const isRed = c.suit === '♥' || c.suit === '♦';
  const isLevel = !c.isJoker && String(c.rank) === LEVEL;
  const cls = `card${isRed ? ' red' : ''}${isLevel ? ' level' : ''}${c.isJoker ? ' joker' : ''}`;
  const corner = c.isJoker
    ? `<div class="tk"><span class="rk">${c.rank}</span><span class="suit">王</span></div>`
    : `<div class="tk"><span class="rk${String(c.rank).length > 1 ? ' w2' : ''}">${c.rank}</span><span class="suit">${c.suit}</span></div>`;
  const pip = `<div class="pip">${c.isJoker ? '王' : c.suit}</div>`;
  return `<div class="${cls}">${corner}${pip}</div>`;
}

const groups = groupHand(hand);
const body = groups.map((g) => `<div class="hgroup">${g.cards.map(cardHTML).join('')}</div>`).join('');

const html = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<title>手牌排布预览</title>
<style>
${style}
${table}
body { background:#123a2f; margin:0; padding:0; }
.preview-wrap { padding: 10px 0; }
.pv-title { color:#e8d9a8; font-size:12px; text-align:center; margin:6px 0 2px; opacity:.85; }
.pv-spacer { height: 14px; }
</style>
</head><body>
<div class="preview-wrap" aria-hidden="true">
  <div class="pv-title" aria-hidden="true">新排布 · 同点数叠成一列（26 张，打 2）</div>
  <div class="myhand" aria-hidden="true">${body}</div>
  <div class="pv-spacer"></div>
  <div class="pv-title" aria-hidden="true">选中态示例（A♠ 与 9♥ 浮起）</div>
  <div class="myhand" aria-hidden="true">${body}</div>
</div>
<script>
  // 给第二组加点选中示例
  const rows = document.querySelectorAll('.myhand');
  if (rows[1]) {
    const cards = rows[1].querySelectorAll('.card');
    if (cards[6]) cards[6].classList.add('selected');
    if (cards[18]) cards[18].classList.add('selected');
  }
</script>
</body></html>`;

const out = '/sdcard/Download/DSH-Go/hand-preview.html';
fs.writeFileSync(out, html);
console.log('写出', out, html.length, 'bytes');
