// P6 HTTP 补收（2026-12-04 23:2x）：ssh 损坏时，走同网段 HTTP 拿回 P6 数据。
// P6 上先起服务：cd ~/gdcluster/50be285fd7cd && python3 -m http.server 8899
// 用法: bash tools/_p6_http_backfill.sh   先 wget，再本脚本合并去重
// 逐行复合键 (gameId,step,seat) 去重，幂等可多次运行。
import { createReadStream, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';

const OUT = process.argv[2] || 'data/selfplay_bc_10k.jsonl';
const P6FILES = ['/tmp/p6_http_gen_part_tmp.jsonl', '/tmp/p6_http_seg_p6_resume.jsonl'];
const gn = (id) => Number(String(id).replace(/^g/, '')) || 0;

// 读现有数据集
const seen = new Set();
const rows = [];
if (existsSync(OUT)) {
  for await (const line of createInterface({ input: createReadStream(OUT), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    seen.add(`${o.gameId}|${o.step}|${o.seat}`);
    rows.push({ line, gn: gn(o.gameId), step: o.step, seat: o.seat });
  }
}
console.log(`现有 ${rows.length} 行`);

// 合并 P6 文件
let added = 0, dup = 0;
for (const f of P6FILES) {
  if (!existsSync(f)) { console.log(`跳过 ${f}（不存在）`); continue; }
  let n = 0, d = 0;
  for await (const line of createInterface({ input: createReadStream(f), crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const k = `${o.gameId}|${o.step}|${o.seat}`;
    if (seen.has(k)) { d++; dup++; continue; }
    seen.add(k);
    rows.push({ line, gn: gn(o.gameId), step: o.step, seat: o.seat });
    n++; added++;
  }
  console.log(`${f.split('/').pop()}: +${n} 行（重复 ${d}）`);
}
rows.sort((a, b) => (a.gn - b.gn) || (a.step - b.step) || (a.seat - b.seat));
writeFileSync(`${OUT}.tmp`, rows.map(r => r.line).join('\n') + '\n');
execFileSync('mv', [`${OUT}.tmp`, OUT]);
console.log(`补收完成：+${added} 行，重复 ${dup}，总计 ${rows.length}`);
const ids = new Set(rows.map(r => r.gn));
const missing = []; for (let g = 0; g <= 9999; g++) if (!ids.has(g)) missing.push(g);
console.log(`验收：gameId 覆盖 ${ids.size}/10000，缺口 ${missing.length}${missing.length ? '（前20: '+missing.slice(0,20).join(',')+'）' : ''}`);
