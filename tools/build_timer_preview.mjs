// 倒计时 UI + 15 秒模拟选中预览。产出 /sdcard/Download/DSH-Go/timer-preview.html
import fs from 'node:fs';
import path from 'node:path';
const root = '/root/workspace/life/muse-games/public';
const style = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
const table = fs.readFileSync(path.join(root, 'table.css'), 'utf8');
const logoB64 = fs.readFileSync(path.join(root, 'assets/joker-emblem.png')).toString('base64');

const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>倒计时托管预览</title>
<style>${style}${table}
body{margin:0;background:#123a2f;color:#fff}
.pv-title{color:#e8d9a8;font-size:12px;text-align:center;padding:8px}
.pv-box{max-width:520px;margin:0 auto;padding:10px}
</style></head><body>
<div class="pv-title" aria-hidden="true">20秒托管 · 15秒自动选中建议牌（可反悔）</div>
<div class="pv-box">
  <div class="turn-countdown" id="turn-countdown"></div>
  <div class="myhand" id="myhand" aria-hidden="true">
    <div class="hgroup"><div class="card joker big"><span class="j-logo" style="background-image:url(data:image/png;base64,${logoB64})"></span><span class="j-label">大王</span></div></div>
    <div class="hgroup"><div class="card"><span class="pip" style="background-image:url(data:image/png;base64,${logoB64})"></span><span class="corner"><span class="rk">A</span><span class="suit">♥</span></span></div>
      <div class="card selected"><span class="pip" style="background-image:url(data:image/png;base64,${logoB64})"></span><span class="corner"><span class="rk">A</span><span class="suit">♠</span></span></div></div>
    <div class="hgroup"><div class="card"><span class="pip" style="background-image:url(data:image/png;base64,${logoB64})"></span><span class="corner"><span class="rk">K</span><span class="suit">♦</span></span></div></div>
  </div>
  <div class="actions-row">
    <button class="ghost">提示</button><button class="primary">出牌</button><button class="ghost">不要</button>
  </div>
</div>
<script>
// 模拟真实倒计时：每 250ms 刷新，15 秒(剩5秒)时建议牌已选中（这里静态展示选中态）
const bar=document.getElementById('turn-countdown');
let start=Date.now();
function tick(){
  const left=Math.max(0,20000-(Date.now()-start));
  const sec=Math.ceil(left/1000);
  const pct=Math.max(0,Math.min(100,left/20000*100));
  bar.innerHTML='<span>托管倒计时</span><span class="tc-num'+(sec<=5?' urgent':'')+'">'+sec+'s</span><span class="tc-bar"><i style="width:'+pct+'%"></i></span><span>建议出牌</span>';
  if(left>0) setTimeout(tick,250);
}
tick();
</script>
</body></html>`;
const out = '/sdcard/Download/DSH-Go/timer-preview.html';
fs.writeFileSync(out, html);
console.log('写出', out, html.length, 'bytes');
