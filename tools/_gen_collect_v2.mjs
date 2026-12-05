// 收编器 v2（2026-12-04 20:2x）：
//  - 支持每节点多段文件（重启事故后本机拆 a/b/c、WSL 补 P6 缺口）
//  - 每段显式 giStart / giEnd，按 giStart 排序拼接
//  - 逐行去重，复合键 (gameId, step, seat)：P6 回家后本地段可能与 WSL 补跑段重复，
//    同公式逐位一致，去重安全；一个 gameId 的 ~117 行全部保留（不能只按 gameId 存一行）
//  - 验收：gameId g0..g9999 无缺口、行数 ~1.1M、每行含 action
//  - 不主动重跑任何数据；只探测并拉回，进程消失即收
import { execFile, execSync } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, existsSync, createReadStream } from 'node:fs';
import { dirname } from 'node:path';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline';
const exec = promisify(execFile);

const HASH = process.argv[2] || '50be285fd7cd';
const OUT = process.argv[3] || 'data/selfplay_bc_10k.jsonl';
const ONCE = process.argv.includes('--once'); // 跳过轮询，立即收集合并（手动验收用）
const SSHF = `${homedir()}/.ssh/config`;
const SSH_OPTS = ['-F', SSHF, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=8', '-o', 'ConnectTimeout=20'];
const D_LOCAL = `/root/gdcluster/${HASH}`;
const D_REMOTE = `~/gdcluster/${HASH}`;

// { name, host, giStart, giEnd, files:[候选文件名] }
// done 优先于 tmp；同一 gi 段若有多个来源（P6 本地 + WSL 补跑），都收，靠复合键去重
// 重启事故后每段可能有「原片 + 续跑片」两个来源，全部收集靠复合键去重。
const SEGMENTS = [
  // 本机：原片 + 3 段冲刺片 + 3 段续跑片（续跑从断点下一局起重跑整局，逐位一致）
  { name: 'L0',  host: null, giStart: 0,    giEnd: 1737, files: ['seg_local_0.jsonl'] },
  { name: 'La',  host: null, giStart: 1738, giEnd: 2620, files: ['seg_local_a.jsonl'] },
  { name: 'Lb',  host: null, giStart: 2621, giEnd: 3500, files: ['seg_local_b.jsonl'] },
  { name: 'Lc',  host: null, giStart: 3501, giEnd: 4586, files: ['seg_local_c.jsonl'] },
  { name: 'Lr1', host: null, giStart: 2117, giEnd: 2620, files: ['seg_local_r1b.jsonl'] },
  { name: 'Lr2', host: null, giStart: 2998, giEnd: 3500, files: ['seg_local_r2b.jsonl'] },
  { name: 'Lr3', host: null, giStart: 3863, giEnd: 4586, files: ['seg_local_r3b.jsonl'] },
  // P6：原片到 g5867；续跑片 g5868..7017
  { name: 'P6a',  host: 'pixel6pro', giStart: 4587, giEnd: 5867, files: ['gen_part_tmp.jsonl', 'gen_part_done.jsonl'] },
  { name: 'P6res',host: 'pixel6pro', giStart: 5868, giEnd: 7017, files: ['seg_p6_resume.jsonl'] },
  // WSL：原段 + P6 缺口补跑（与 P6res 冗余，去重安全）
  { name: 'Wmain',host: 'wsl', giStart: 7018, giEnd: 9127, files: ['gen_part_done.jsonl', 'gen_part_tmp.jsonl'] },
  { name: 'Wgap', host: 'wsl', giStart: 5669, giEnd: 7017, files: ['seg_wsl_p6gap.jsonl'] },
  { name: 'Whelp',host: 'wsl', giStart: 4161, giEnd: 4586, files: ['seg_wsl_help_r3b.jsonl'] },
  // HCX
  { name: 'H',    host: 'hcxbaiyefeng', giStart: 9128, giEnd: 9999, files: ['gen_part_tmp.jsonl', 'gen_part_done.jsonl'] },
].sort((a, b) => a.giStart - b.giStart);

async function sh(host, cmd, timeoutMs = 180000) {
  const file = host ? 'ssh' : 'bash';
  const args = host ? [...SSH_OPTS, host, cmd] : ['-c', cmd];
  const { stdout } = await exec(file, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

// 探测主机上是否还有 gen_dataset（按 host 去重）
const HOSTS = [...new Set(SEGMENTS.map(s => s.host).filter(Boolean))];
const MAX_ROUNDS = ONCE ? 1 : 600; // --once 只跑一轮探测即收集
let allDone = false;
for (let round = 0; round < MAX_ROUNDS; round++) {
  const probes = await Promise.all([null, ...HOSTS].map(async (h) => {
    try {
      const c = (await sh(h, "ps aux 2>/dev/null | grep 'gen_dataset' | grep -v grep | wc -l", 180000)).trim();
      return { h, alive: Number(c) > 0, err: null };
    } catch (e) {
      // P6 ssh 损坏时探测必失败：但其 g5669..7017 已由 WSL gap 完整覆盖，
      // 不依赖 P6，故探测失败不阻塞（否则收编器死锁）。其它主机保守视为 alive。
      if (h === 'pixel6pro') return { h, alive: false, err: (e.message || '').slice(0, 40) };
      return { h, alive: true, err: (e.message || '').slice(0, 40) };
    }
  }));
  const alive = probes.filter(p => p.alive);
  if (!alive.length) { console.log(`[${new Date().toISOString().slice(11,19)}] 第 ${round} 轮：所有主机 gen_dataset 已结束`); allDone = true; break; }
  console.log(`[${new Date().toISOString().slice(11,19)}] 第 ${round} 轮：${alive.length} 台仍在跑 (${alive.map(p => p.h || '本机').join(',')})`);
  await new Promise(r => setTimeout(r, 60000));
}
if (!allDone) console.log('轮询达上限，仍尝试收集当前已有数据');

// ---- 拉回、逐行解析、复合键去重 ----
mkdirSync(dirname(OUT), { recursive: true });
const tmpDir = `/tmp/gencollect_v2/${HASH}`;
mkdirSync(tmpDir, { recursive: true });

const seen = new Set();   // `${gameId}|${step}|${seat}`
const rows = [];          // 保留的行（原样字符串）
const stats = { fetched: 0, lines: 0, dup: 0, bad: 0 };
const gameNum = (id) => Number(String(id).replace(/^g/, '')) || 0;

for (const seg of SEGMENTS) {
  const dir = seg.host ? D_REMOTE : D_LOCAL;
  for (const fname of seg.files) {
    const local = `${tmpDir}/${seg.name}_${fname}`;
    const src = `${dir}/${fname}`;
    try {
      if (seg.host) await exec('scp', ['-q', ...SSH_OPTS, `${seg.host}:${src}`, local], { timeout: 900000 });
      else if (existsSync(src)) await exec('cp', [src, local]);
      else continue;
    } catch { continue; }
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

// ---- 排序：gameId 数值 → step → seat，保证与单机逐位一致 ----
rows.sort((a, b) => (a.gn - b.gn) || (a.step - b.step) || (a.seat - b.seat));
const tmpOut = `${OUT}.tmp`;
writeFileSync(tmpOut, rows.map(r => r.line).join('\n') + (rows.length ? '\n' : ''));
// 原子替换
execSync('mv', [tmpOut, OUT]);
console.log(`合并完成 → ${OUT}  行数=${rows.length}  重复去掉=${stats.dup}  坏行=${stats.bad}  拉取文件=${stats.fetched}`);

// ---- 验收 ----
const ids = new Set(rows.map(r => r.gn));
const missing = [];
for (let g = 0; g <= 9999; g++) if (!ids.has(g)) missing.push(g);
const badAction = rows.filter(r => { try { return !('action' in JSON.parse(r.line)); } catch { return true; } }).length;
console.log(`验收：gameId 覆盖 ${ids.size}/10000，缺口 ${missing.length} 个${missing.length ? '（前 20: ' + missing.slice(0,20).join(',') + '）' : ''}`);
console.log(`验收：每行含 action = ${rows.length - badAction}/${rows.length}`);
if (missing.length || badAction) process.exitCode = 1;
