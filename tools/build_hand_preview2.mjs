// 手牌精致化 + 大小王 logo 预览。产出 /sdcard/Download/DSH-Go/hand-preview2.html
import fs from 'node:fs';
import path from 'node:path';
import { cardValue } from '../games/guandan/evaluation.js';
const root = '/root/workspace/life/muse-games/public';
const style = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const table = fs.readFileSync(path.join(root, 'table.css'), 'utf8');
const logoB64 = fs.readFileSync(path.join(root, 'assets/joker-emblem.png')).toString('base64');

const LEVEL = '2';
const RANKS = '23456789';
const hand = [
  { rank: '小', suit: '王', isJoker: true, isBig: false },
  { rank: '大', suit: '王', isJoker: true, isBig: true },
  { rank: '2', suit: '♦' },
  { rank: 'A', suit: '♦' }, { rank: 'A', suit: '♥' }, { rank: 'A', suit: '♠' },
  { rank: 'K', suit: '♦' }, { rank: 'K', suit: '♣' }, { rank: 'K', suit: '♥' },
  { rank: 'J', suit: '♦' }, { rank: 'J', suit: '♣' }, { rank: 'J', suit: '♥' },
  { rank: '10', suit: '♥' }, { rank: '9', suit: '♦' }, { rank: '9', suit: '♥' },
  { rank: '8', suit: '♦' }, { rank: '8', suit: '♥' }, { rank: '8', suit: '♣' },
  { rank: '7', suit: '♦' }, { rank: '7', suit: '♣' }, { rank: '5', suit: '♣' },
];
const cv = (c) => {
  // 王 1000/900、级牌 800：转调 L0 唯一牌力出口 evaluation.cardValue
  if (c.isJoker || String(c.rank) === LEVEL) return cardValue(c, LEVEL);
  return RANKS.indexOf(c.rank) >= 0 ? +c.rank : ['10','J','Q','K','A'].indexOf(c.rank) + 10;
};
const groups = [];
for (const c of [...hand].sort((a,b)=>cv(b)-cv(a))) {
  const k = cv(c), last = groups[groups.length-1];
  if (last && last.k === k) last.cards.push(c); else groups.push({k,cards:[c]});
}
function cardHTML(c) {
  if (c.isJoker) return `<div class="card joker ${c.isBig?'big':'small'}"><span class="j-logo" style="background-image:url(data:image/png;base64,${logoB64})"></span><span class="j-label">${c.isBig?'大王':'小王'}</span></div>`;
  const red = c.suit==='♥'||c.suit==='♦';
  const level = String(c.rank)===LEVEL;
  const corner = `<span class="rk${String(c.rank).length>1?' w2':''}">${c.rank}</span><span class="suit">${c.suit}</span>`;
  return `<div class="card ${red?'red':''} ${level?'level':''}"><span class="pip" style="background-image:url(data:image/png;base64,${logoB64})"></span><span class="corner">${corner}</span></div>`;
}
const body = groups.map(g=>`<div class="hgroup">${g.cards.map(cardHTML).join('')}</div>`).join('');
const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>精致手牌预览</title>
<style>
${style}${table}
body{margin:0;background:#123a2f}
.pv-title{color:#e8d9a8;font-size:12px;text-align:center;padding:10px 0 2px;opacity:.85}
</style></head><body aria-hidden="true">
<div class="pv-title">精致手牌 + 酱酒徽标大小王（${hand.length} 张，打 2）</div>
<div class="myhand">${body}</div>
<div class="pv-title">出牌 mini 对照</div>
<div class="seat-play" style="padding:10px">
  <div class="mini joker big"><span class="m-logo" style="background-image:url(data:image/png;base64,${logoB64})"></span><span class="m-jlabel">大王</span></div>
  <div class="mini joker small"><span class="m-logo" style="background-image:url(data:image/png;base64,${logoB64});filter:grayscale(1)"></span><span class="m-jlabel">小王</span></div>
  <div class="mini red"><span class="m-rk">A</span><span class="m-suit">♥</span></div>
  <div class="mini"><span class="m-rk">K</span><span class="m-suit">♠</span></div>
  <div class="mini red"><span class="m-rk w2">10</span><span class="m-suit">♦</span></div>
</div>
</body></html>`;
const out = '/sdcard/Download/DSH-Go/hand-preview2.html';
fs.writeFileSync(out, html);
console.log('写出', out, html.length, 'bytes');
