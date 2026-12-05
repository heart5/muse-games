// 预览：把贵州酱酒 logo 作为牌桌中央淡水印。
// 用真实 CSS + 真实 logo，产出 /sdcard/Download/DSH-Go/logo-preview.html
import fs from 'node:fs';
import path from 'node:path';

const root = '/root/workspace/life/muse-games/public';
const table = fs.readFileSync(path.join(root, 'table.css'), 'utf8');
const style = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const logoB64 = fs.readFileSync(path.join(root, 'assets/guizhou-jiangjiu-logo.png')).toString('base64');
const emblemB64 = fs.readFileSync(path.join(root, 'assets/guizhou-jiangjiu-emblem.png')).toString('base64');

const watermarkCSS = `
/* ===== logo 水印预览（三档透明度对比） ===== */
.table-wrap { position: relative; }
.table-wrap .brand-watermark {
  position: absolute;
  left: 50%; top: 46%;
  transform: translate(-50%, -50%);
  width: min(46vw, 260px);
  pointer-events: none;
  z-index: 0;
  opacity: var(--wm, .12);
  filter: grayscale(.15);
}
.table-wrap .brand-watermark img { width: 100%; display: block; }
.center { position: relative; z-index: 1; }
.seat, #self-seat { position: relative; z-index: 2; }
.pv-wrap { display:flex; flex-direction:column; gap:6px; }
.pv-row { min-height:170px; }
.pv-label { color:#e8d9a8; font-size:11px; text-align:center; opacity:.8; padding:2px 0; }
`;

const row = (label, src, op) => `
<div class="pv-row">
  <div class="pv-label" aria-hidden="true">${label}</div>
  <div class="table-wrap" style="height:150px">
    <div class="brand-watermark" style="--wm:${op}"><img src="${src}"></div>
    <div class="center"><div class="last-play"><div class="label">待压 · 对手：5张炸弹</div></div></div>
  </div>
</div>`;

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>贵州酱酒 logo 水印预览</title>
<style>${style}${table}${watermarkCSS}
body{margin:0;background:#0e1f18}
</style></head><body aria-hidden="true">
<div class="pv-wrap">
${row('彩色横幅 · 透明度 0.10', 'data:image/png;base64,' + logoB64, 0.10)}
${row('彩色横幅 · 透明度 0.16', 'data:image/png;base64,' + logoB64, 0.16)}
${row('白色徽标 · 透明度 0.10', 'data:image/png;base64,' + emblemB64, 0.10)}
${row('白色徽标 · 透明度 0.16', 'data:image/png;base64,' + emblemB64, 0.16)}
</div></body></html>`;

const out = '/sdcard/Download/DSH-Go/logo-preview.html';
fs.writeFileSync(out, html);
console.log('写出', out, html.length, 'bytes');
