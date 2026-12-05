// 收集模式：等待远端 gen_dataset 分片自然结束，再拉回合并（不重跑）
// 修正（17:10）：
//  1. 补 Pixel6Pro 段（gi 4587..7017），人不在局域网时走跳板别名 pixel6pro
//  2. 轮询上限 600 轮（10 小时），不再由外层 timeout 提前杀掉
//  3. 先找 gen_part_done.jsonl，没有再退回 gen_part_tmp.jsonl（wrapper 跑完会 mv）
//  4. 合并按 gi 段号排序，不按数组顺序
//  5. execFile 直接 spawn ssh 时不会自动读 ~/.ssh/config 的别名 → 必须显式 -F，否则 ENOENT
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { homedir } from 'node:os';
const exec = promisify(execFile);

const HASH = process.argv[2] || '50be285fd7cd';
const OUT = process.argv[3] || 'data/selfplay_bc_10k.jsonl';
// giStart 用于合并排序；host 为空=本机
const NODES = [
  { host: null, name: '本机', giStart: 0, dir: `/root/gdcluster/${HASH}` },
  { host: 'pixel6pro', name: 'Pixel6Pro', giStart: 4587, dir: `~/gdcluster/${HASH}` },
  { host: 'wsl', name: 'WSL', giStart: 7018, dir: `~/gdcluster/${HASH}` },
  { host: 'hcxbaiyefeng', name: 'HCX', giStart: 9128, dir: `~/gdcluster/${HASH}` },
].sort((a, b) => a.giStart - b.giStart);

const SSHF = `${homedir()}/.ssh/config`;
const SSH_OPTS = ['-F', SSHF, '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=8', '-o', 'ConnectTimeout=20'];
async function sh(host, cmd, timeoutMs = 120000) {
  // 注意：execFile 的 file 是「命令」，不是 host；远端要写成 ssh <host> <cmd>
  const file = host ? 'ssh' : 'bash';
  const args = host ? [...SSH_OPTS, host, cmd] : ['-c', cmd];
  const { stdout } = await exec(file, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

const MAX_ROUNDS = 600; // 10 小时
let allDone = false;
for (let round = 0; round < MAX_ROUNDS; round++) {
  // 并行探测：串行时跳板节点首连可达 20s，会把后面节点一起拖超时
  const probes = await Promise.all(NODES.map(async (n) => {
    try {
      const c = (await sh(n.host, "ps aux 2>/dev/null | grep 'gen_dataset' | grep -v grep | wc -l", 180000)).trim();
      return { n, alive: Number(c) > 0, err: null };
    } catch (e) { return { n, alive: true, err: e.message.slice(0, 40) }; }
  }));
  let alive = 0; const detail = [];
  for (const p of probes) {
    if (p.alive) { alive++; detail.push(p.err ? `${p.n.name}(ssh失败)` : p.n.name); }
  }
  if (alive === 0) { console.log(`第 ${round} 轮：全部结束`); allDone = true; break; }
  console.log(`[${new Date().toISOString().slice(11, 19)}] 第 ${round} 轮：${alive} 个节点仍在跑 (${detail.join(',')})`);
  await new Promise(r => setTimeout(r, 60000));
}
if (!allDone) console.log('轮询达上限，仍尝试收集当前已有数据');

// 收集
mkdirSync(dirname(OUT), { recursive: true });
const parts = [];
await Promise.all(NODES.map(async (n) => {
  const partFile = `/tmp/gencollect_${HASH}_${n.name}.jsonl`;
  try {
    // 先 done 后 tmp；两个都试
    const cands = [`${n.dir}/gen_part_done.jsonl`, `${n.dir}/gen_part_tmp.jsonl`];
    let got = null;
    for (const f of cands) {
      try {
        if (n.host) await exec('scp', ['-q', ...SSH_OPTS, `${n.host}:${f}`, partFile], { timeout: 900000 });
        else await exec('cp', [f, partFile]);
        got = f;
        break;
      } catch { /* 试下一个 */ }
    }
    if (!got) throw new Error('done/tmp 都不存在或拉取失败');
    const s = readFileSync(partFile, 'utf8');
    const lines = s.split('\n');
    // 去掉最后一行（可能半截）
    const valid = lines.slice(0, -1).filter(l => l.trim());
    const clean = [];
    for (const l of valid) { try { JSON.parse(l); clean.push(l); } catch { /* 丢弃坏行 */ } }
    writeFileSync(partFile, clean.join('\n') + '\n');
    console.log(`${n.name} (giStart ${n.giStart}) ← ${got.split('/').pop()}: ${clean.length} 行有效`);
    parts.push({ n, partFile, count: clean.length });
  } catch (e) { console.log(`${n.name} 收集失败: ${e.message.slice(0, 120)}`); }
}));
parts.sort((a, b) => a.n.giStart - b.n.giStart);
writeFileSync(OUT, '');
for (const p of parts) {
  writeFileSync(OUT, readFileSync(p.partFile), { flag: 'a' });
  console.log(`合并 ${p.n.name}: +${p.count} 行`);
}
const total = readFileSync(OUT, 'utf8').trim().split('\n').length;
console.log(`合并完成 → ${OUT}  ${total} 行`);
