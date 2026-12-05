// DAgger 2000 局收编器（2026-12-05）：
//  - 沿用 _gen_collect_v2 的拉取/复合键去重逻辑，但段表换成 DAgger 五节点
//  - 全部为 tmp 文件（SSH 断在 mv 之前），worker 已退出，--once 不轮询
//  - 验收：gameId g0..g1999 无缺口、行数 309398、每行含 action
//  - 复合键 (gameId, step, seat) 去重仅用于本批分片内部；
//    与 data/selfplay_bc_10k.jsonl 混合时“不要”按此键去重（DAgger 复用 g0..g1999 种子，
//    状态是 net 自己走出来的，键会撞车，去重会误删）——混合直接 concat 即可。
import { execFile, execSync } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFileSync, mkdirSync, existsSync, createReadStream, createWriteStream } from 'node:fs';
import { dirname } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
const exec = promisify(execFile);

const HASH = 'cc6eda4305af';
const OUT = 'data/selfplay_dagger.jsonl';
const SSHF = `${homedir()}/.ssh/config`;
const SSH_OPTS = ['-F', SSHF, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=8', '-o', 'ConnectTimeout=20'];
const D_LOCAL = `/root/gdcluster/${HASH}`;
const D_REMOTE = `~/gdcluster/${HASH}`;

// 各节点末局号精确对应分配区间；只有 gen_part_tmp.jsonl（无 done）
const SEGMENTS = [
  { name: 'L',  host: null,            giStart: 0,    giEnd: 865,  files: ['gen_part_tmp.jsonl'] },
  { name: 'P6', host: 'pixel6pro',     giStart: 866,  giEnd: 1324, files: ['gen_part_tmp.jsonl'] }, // 跳板别名，LAN 此刻不稳
  { name: 'W',  host: 'wsl',           giStart: 1325, giEnd: 1722, files: ['gen_part_tmp.jsonl'] },
  { name: 'H',  host: 'hcxbaiyefeng',  giStart: 1723, giEnd: 1887, files: ['gen_part_tmp.jsonl'] },
  { name: 'P50',host: 'p50pro_any',    giStart: 1888, giEnd: 1999, files: ['gen_part_tmp.jsonl'] },
].sort((a, b) => a.giStart - b.giStart);

async function sh(host, cmd, timeoutMs = 180000) {
  const file = host ? 'ssh' : 'bash';
  const args = host ? [...SSH_OPTS, host, cmd] : ['-c', cmd];
  const { stdout } = await exec(file, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

mkdirSync(dirname(OUT), { recursive: true });
const tmpDir = `/tmp/gencollect_v2/${HASH}_dagger`;
mkdirSync(tmpDir, { recursive: true });

const seen = new Set();   // `${gameId}|${step}|${seat}` —— 仅本批分片内去重
const rows = [];
const stats = { fetched: 0, lines: 0, dup: 0, bad: 0 };
const gameNum = (id) => Number(String(id).replace(/^g/, '')) || 0;

for (const seg of SEGMENTS) {
  const dir = seg.host ? D_REMOTE : D_LOCAL;
  for (const fname of seg.files) {
    const local = `${tmpDir}/${seg.name}_${fname}`;
    const src = `${dir}/${fname}`;
    try {
      if (seg.host) {
        // 可续传：tail -c +<have+1> 从断点续，整段一次拉完；失败保留已下部分下次续。
        const fs = await import('node:fs');
        for (let attempt = 0; attempt < 30; attempt++) {
          const have = existsSync(local) ? fs.statSync(local).size : 0;
          const total = Number((await sh(seg.host, `wc -c < ${src}`)).trim());
          if (have >= total) break;
          const cmd = `tail -c +${have + 1} ${src}`;
          const { stdout } = await exec('ssh', [...SSH_OPTS, seg.host, cmd], { timeout: 600000, maxBuffer: 128 * 1024 * 1024, encoding: 'buffer' });
          fs.appendFileSync(local, stdout);
        }
      }
      else if (existsSync(src)) await exec('cp', [src, local]);
      else continue;
    } catch (e) { console.log(`${seg.name} ← ${fname}: 拉取失败 ${(e.message||'').slice(0,60)}`); continue; }
    stats.fetched++;
    let n = 0, d = 0, b = 0;
    const rl = createInterface({ input: createReadStream(local), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      let o;
      try { o = JSON.parse(line); } catch { b++; continue; }
      if (!o.gameId || o.step === undefined || o.seat === undefined) { b++; continue; }
      const key = `${o.gameId}|${o.step}|${o.seat}`;
      if (seen.has(key)) { d++; stats.dup++; continue; }
      seen.add(key);
      rows.push({ line, gn: gameNum(o.gameId), step: o.step, seat: o.seat });
      n++; stats.lines++;
    }
    stats.bad += b;
    console.log(`${seg.name} ← ${fname}: +${n} 行（重复 ${d}，坏行 ${b}）`);
  }
}

rows.sort((a, b) => (a.gn - b.gn) || (a.step - b.step) || (a.seat - b.seat));
const tmpOut = `${OUT}.tmp`;
{
  const ws = createWriteStream(tmpOut);
  for (const r of rows) if (!ws.write(r.line + '\n')) await new Promise(res => ws.once('drain', res));
  await new Promise(res => { ws.end(); ws.on('finish', res); });
}
execSync(`mv "${tmpOut}" "${OUT}"`);
console.log(`合并完成 → ${OUT}  行数=${rows.length}  重复去掉=${stats.dup}  坏行=${stats.bad}  拉取文件=${stats.fetched}`);

const ids = new Set(rows.map(r => r.gn));
const missing = [];
for (let g = 0; g <= 1999; g++) if (!ids.has(g)) missing.push(g);
const badAction = rows.filter(r => { try { return !('action' in JSON.parse(r.line)); } catch { return true; } }).length;
console.log(`验收：gameId 覆盖 ${ids.size}/2000，缺口 ${missing.length} 个${missing.length ? '（前 20: ' + missing.slice(0,20).join(',') + '）' : ''}`);
console.log(`验收：每行含 action = ${rows.length - badAction}/${rows.length}`);
if (missing.length || badAction || rows.length !== 309398) { console.log('验收未通过'); process.exitCode = 1; }
