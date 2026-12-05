// P6 回家后补收段（2026-12-04）：把 P6 本地 g4587..5668 记录补进已合并的数据集。
// 用法: node tools/_p6_backfill.mjs data/selfplay_bc_10k.jsonl
// 逐行复合键 (gameId,step,seat) 去重；若已有则不重复写。
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { createReadStream, writeFileSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
const exec = promisify(execFile);
const OUT = process.argv[2] || 'data/selfplay_bc_10k.jsonl';
const HASH = '50be285fd7cd';
const SSHF = `${homedir()}/.ssh/config`;
const SSH_OPTS = ['-F', SSHF, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=8', '-o', 'ConnectTimeout=20'];
const local = `/tmp/p6_backfill_${HASH}.jsonl`;

// 从 P6 拉（done 优先，退 tmp）
let got = null;
for (const f of ['gen_part_done.jsonl', 'gen_part_tmp.jsonl']) {
  try {
    await exec('scp', ['-q', ...SSH_OPTS, `pixel6pro:~/gdcluster/${HASH}/${f}`, local], { timeout: 900000 });
    got = f; break;
  } catch { /* 试下一个 */ }
}
if (!got) { console.log('P6 仍不可达或文件不存在，跳过'); process.exit(1); }
console.log(`P6 来源: ${got}`);

// 读现有数据集，建立复合键集合 + 行数组
const seen = new Set();
const rows = [];
const gn = (id) => Number(String(id).replace(/^g/, '')) || 0;
for await (const line of createInterface({ input: createReadStream(OUT), crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let o; try { o = JSON.parse(line); } catch { continue; }
  seen.add(`${o.gameId}|${o.step}|${o.seat}`);
  rows.push({ line, gn: gn(o.gameId), step: o.step, seat: o.seat });
}
console.log(`现有 ${rows.length} 行`);

let added = 0, dup = 0;
for await (const line of createInterface({ input: createReadStream(local), crlfDelay: Infinity })) {
  if (!line.trim()) continue;
  let o; try { o = JSON.parse(line); } catch { continue; }
  const k = `${o.gameId}|${o.step}|${o.seat}`;
  if (seen.has(k)) { dup++; continue; }
  seen.add(k);
  rows.push({ line, gn: gn(o.gameId), step: o.step, seat: o.seat });
  added++;
}
rows.sort((a, b) => (a.gn - b.gn) || (a.step - b.step) || (a.seat - b.seat));
writeFileSync(`${OUT}.tmp`, rows.map(r => r.line).join('\n') + '\n');
execFileSync('mv', [`${OUT}.tmp`, OUT]);
console.log(`补收完成：+${added} 行，重复 ${dup}，总计 ${rows.length}`);
const ids = new Set(rows.map(r => r.gn));
const missing = []; for (let g=0; g<=9999; g++) if (!ids.has(g)) missing.push(g);
console.log(`gameId 覆盖 ${ids.size}/10000，缺口 ${missing.length}`);
