#!/usr/bin/env node
// ⚠️ DEPRECATED（2026-12-08）：调度职责已迁到公用件 /root/workspace/dsh-cluster/。
//    本文件**保留作回退路径，勿删**。`node tools/baseline.mjs --cluster-bin legacy` 可回退到此。
//    新调用请用 dsh-cluster；240 局 v1/v2 双验证逐位一致、新包快约 15%。
//    注：下方原注释「节点失败份额重分给健康节点」与实际行为不符——掉线份额直接丢弃、
//    不补局；门禁须核对产出局数。此行为与新包一致，属调度器已知取舍。
//
// 跨机集群跑分器：主节点切分任务 → 通过 SSH 分发到各节点 → 汇总结果。
//
// 设计（2026-12-04）：
//   - 无守护进程、无常驻服务：每次运行临时 SSH 拉起远端 node，跑完即退。
//     「随时启用」靠这个——不需要在手机上常驻服务占资源。
//   - 代码同步：主节点打包 tools/ + games/ 一次性推送到远端 ~/gdcluster/<hash>/，
//     同版本复用，避免每次传输。
//   - 容错：某节点失败/超时就把它那份重新分给健康节点，不阻塞整体。
//
// 用法:
//   node tools/cluster.mjs --games 480 --tiers 3,5 [--engine v1] [--procs-per-node 4]
//   node tools/cluster.mjs --probe                    # 只探测节点健康与算力

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const exec = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : def;
}

// 集群节点配置：weight 按实测吞吐标定（本机=1.0 基准）
// 2026-12-04 B 线扩容：JS 基准实测（2e7 循环 ms）本机194/Pixel6Pro366/WSL421/HCX1016
// weight ∝ 1/耗时；本机 procs 3（8 核不跑满，留给系统与 DSH 本体）
// WSL 用已有 conda node（~/miniconda3/envs/lsp/bin/node v24.13.0，见 wsl-env 权威档，不新装）
// HCX 慢但 8 核基本闲置（load 0.3），低权重搭便车
const NODE_PATHS = {
  wsl: '~/miniconda3/envs/lsp/bin/node',
};
// LAN 直连优先：同 WiFi 用 pixel6pro_lan（0.56s vs 跳板 3.5s），外出时 GD_CLUSTER_LAN=0 回退跳板别名
const P6_HOST = process.env.GD_CLUSTER_LAN === '0' ? 'pixel6pro' : 'pixel6pro_lan';
const NODES = [
  { host: null, name: '本机proot', weight: 1.00, procs: 5 },
  { host: P6_HOST, name: 'Pixel6Pro', weight: 0.53, procs: 4 },
  { host: 'wsl', name: 'WSL(i7)', weight: 0.46, procs: 3, nodePath: NODE_PATHS.wsl },
  { host: 'hcxbaiyefeng', name: '恒创云HCX', weight: 0.19, procs: 4 },
  // 2026-12-05 P50Pro 入集群：实测 2e7 循环 1489ms（本机 191ms → weight 0.13）。
  // 走 p50pro_any 跳板（HCX 12422），Termux node v26.4.0，procs 2 保守起步。
  // §19 曾因「不稳」排除；现已恢复，容错沿用现有 try/catch：掉线跳过不阻塞，
  // 其份额由 ready 节点按 weight 重分配（无需改分发逻辑）。
  { host: 'p50pro_any', name: 'P50Pro', weight: 0.13, procs: 2 },
];

const GAMES = Number(arg('games', 240));
const TIERS = arg('tiers', '3,5');
const ENGINE = arg('engine', 'v1');
const PROBE_ONLY = process.argv.includes('--probe');
const PROCS_PER_NODE = Number(arg('procs-per-node', 4));
// B 线数据生成模式：--gen --games N --combo 3v3 --out data/xxx.jsonl
const GEN_MODE = process.argv.includes('--gen');
const COMBO = arg('combo', '3v3');
const GEN_OUT = arg('out', 'data/selfplay_gen.jsonl');

// 2026-12-04 修复：长任务（万局 gen 约 1~2h）ssh 会被中间设备判空闲断开，
// 导致远端 node 变成孤儿、主进程收不到结果。加 ServerAlive 保活 + 更大缓冲。
const SSH_OPTS = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=8', '-o', 'TCPKeepAlive=yes'];
async function sh(host, cmd, timeoutMs = 60000) {
  const args = host ? [...SSH_OPTS, host, cmd] : ['-c', cmd];
  const bin = host ? 'ssh' : 'bash';
  const { stdout } = await exec(bin, args, { timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

function bundleHash() {
  const h = createHash('sha1');
  for (const dir of ['games/guandan', 'tools']) {
    const walk = (p) => {
      for (const e of readdirSync(p, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = join(p, e.name);
        if (e.isDirectory()) { if (!/\.bak|node_modules/.test(e.name)) walk(full); }
        else if (/\.(m?js|json)$/.test(e.name) && !/\.bak/.test(e.name)) {
          h.update(full.replace(ROOT, ''));
          h.update(readFileSync(full));
        }
      }
    };
    walk(join(ROOT, dir));
  }
  // §26 BC 评测：模型文件在 data/ 下，纳入 hash 保证重训后节点重新拉代码
  try {
    const mp = join(ROOT, 'data/bc_model.json');
    h.update('data/bc_model.json');
    h.update(readFileSync(mp));
  } catch { /* 模型不存在时忽略 */ }
  return h.digest('hex').slice(0, 12);
}

/** 把代码推送到节点（按内容 hash 缓存），返回远端目录 */
async function syncTo(node, hash) {
  const remoteDir = `~/gdcluster/${hash}`;
  const check = await sh(node.host, `test -f ${remoteDir}/tools/arena_core.mjs && echo ok || echo miss`).catch(() => 'miss');
  if (String(check).trim() === 'ok') return remoteDir;

  const { spawn } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  // 可选文件（bc_runtime/dagger_gen/bc_model）在部分环境（如生产库）不存在，
  // 硬列会让 tar 非零退出、整个节点同步失败（2026-12-05 prod baseline 实测）。
  // 只打包实际存在的路径，缺失项交给消费方按需处理。
  const optional = [
    'tools/eval_core.mjs', 'tools/arena_core.mjs', 'tools/worker.mjs',
    'tools/gen_dataset.mjs', 'tools/bc_runtime.mjs', 'tools/dagger_gen.mjs',
    'data/bc_model.json',
  ].filter((p) => existsSync(join(ROOT, p)));
  const files = ['games/guandan', ...optional].join(' ');
  const tar = spawn('bash', ['-c', `cd ${ROOT} && tar czf - --exclude='*.bak*' ${files}`],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  const unpackCmd = `mkdir -p ${remoteDir} && cd ${remoteDir} && tar xzf -`;
  const un = spawn(node.host ? 'ssh' : 'bash',
    node.host ? [node.host, unpackCmd] : ['-c', unpackCmd],
    { stdio: ['pipe', 'ignore', 'inherit'] });
  tar.stdout.pipe(un.stdin);
  await new Promise((res, rej) => {
    let bad = 0;
    tar.on('exit', (c) => { if (c !== 0) { bad = 1; rej(new Error('tar fail')); } });
    un.on('exit', (c) => { if (!bad) { c === 0 ? res() : rej(new Error('unpack fail ' + c)); } });
  });
  return remoteDir;
}

/** 在节点上跑一段任务 */
async function runOn(node, remoteDir, start, count) {
  const host = node.host;
  // A4 退役清理：移除 GD_BOMB_TIMING 透传（负收益已退役；bench=tier-pair 路径不用该 flag）
  const env = `GD_V2_COMPO=${process.env.GD_V2_COMPO ?? ''}`;
  const bin = node.nodePath || 'node';
  const cmd = `cd ${remoteDir} && ${env} ${bin} tools/worker.mjs --start ${start} --count ${count} --tiers ${TIERS} --engine ${ENGINE} --procs ${node.procs || PROCS_PER_NODE}`;
  const out = await sh(host, cmd, 900000);
  const line = String(out).trim().split('\n').filter((l) => l.startsWith('{')).pop();
  if (!line) throw new Error('no json from node');
  return JSON.parse(line);
}

async function probe() {
  console.log('节点            核数  实测(毫秒/局)  状态');
  for (const n of NODES) {
    try {
      const cp = await sh(n.host, 'nproc', 20000);
      const bin = n.nodePath || 'node';
      const out = await sh(n.host, `${bin} -e "const t=Date.now();let s=0;for(let i=0;i<2e7;i++)s+=i;console.log(Date.now()-t)"`, 30000);
      console.log(`${n.name.padEnd(15)} ${String(cp).trim().padEnd(5)} ${String(out).trim().padEnd(14)} 在线`);
    } catch (e) {
      console.log(`${n.name.padEnd(15)} -     -              离线 (${e.message.slice(0, 30)})`);
    }
  }
}


// ── B 线数据生成分发（2026-12-04）──
// 局号分片：各节点按权重领一段 [giStart, giStart+count)，seed/level/dealer 基于
// 真实全局局号（--gi-start），合并结果与单机全量逐位一致（已验证）。
async function genMain() {
  const { spawnSync } = await import('node:child_process');
  const hash = bundleHash();
  console.log(`集群数据生成：${GAMES} 局 combo=${COMBO} → ${GEN_OUT} | 代码 ${hash}`);
  const t0 = Date.now();
  const ready = [];
  for (const n of NODES) {
    try {
      const dir = await syncTo(n, hash);
      ready.push({ ...n, dir });
      console.log(`  ✓ ${n.name} 就绪 (${dir})`);
    } catch (e) { console.log(`  ✗ ${n.name} 跳过：${e.message.slice(0, 50)}`); }
  }
  if (!ready.length) return console.log('没有可用节点');

  // 按权重切连续局号段
  const wsum = ready.reduce((a, n) => a + n.weight, 0);
  let assigned = 0;
  const jobs = ready.map((n, i) => {
    const count = i === ready.length - 1 ? GAMES - assigned : Math.round(GAMES * (n.weight / wsum));
    assigned += count;
    return { node: n, giStart: assigned - count, count };
  }).filter((j) => j.count > 0);

  const { mkdtempSync, unlinkSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmpOut = mkdtempSync(join(tmpdir(), 'gdgen-'));

  // 并行跑各节点（gen_dataset 单进程一局 ~2.9s，节点内用 sequential——
  // gen 是 CPU 密集，节点内并发靠 node 多进程意义不大，直接靠多节点；HCX 慢给少段）
  const parts = await Promise.all(jobs.map(async (j) => {
    const partFile = join(tmpOut, `part_${String(j.giStart).padStart(6, '0')}.jsonl`);
    const bin = j.node.nodePath || 'node';
    // Termux(Android) 的 /tmp 不可写（EACCES，2026-12-04 实测），统一放节点 home
    const tmpf = `${j.node.dir}/gen_part_tmp.jsonl`;
    // 透传 gen 相关环境变量（GEN_COMPACT=0 → 全量记录，BC 训练必需）
    const GEN_ENV = ['GEN_COMPACT', 'GEN_TIMEBUDGET'].map(k => (process.env[k] != null ? `${k}=${process.env[k]}` : '')).filter(Boolean).join(' ');
    // §26 DAgger：GEN_SCRIPT 可切到 dagger_gen.mjs（net 驱动 + tier5 标注）
    const genScript = process.env.GEN_SCRIPT || 'tools/gen_dataset.mjs';
    const cmd = `cd ${j.node.dir} && ${GEN_ENV} ${bin} ${genScript} ${j.count} ${tmpf} ${COMBO} --gi-start ${j.giStart} && mv ${tmpf} ${j.node.dir}/gen_part_done.jsonl`;
    try {
      await sh(j.node.host, cmd, 10800000);   // 3h，万局全量记录足够
      // 拉回
      const { execFileSync } = await import('node:child_process');
      if (j.node.host) {
        execFileSync('scp', ['-q', ...SSH_OPTS, `${j.node.host}:${j.node.dir}/gen_part_done.jsonl`, partFile], { timeout: 900000 });
      } else {
        // 本机节点：文件就在本地，直接拷（~ 不经 shell 展开会坑 scp/copyfile）
        const { copyFileSync } = await import('node:fs');
        const localDir = j.node.dir.startsWith('~') ? join(os.homedir(), j.node.dir.slice(1)) : j.node.dir;
        copyFileSync(`${localDir}/gen_part_done.jsonl`, partFile);
      }
      const lines = readFileSync(partFile, 'utf8').trim().split('\n').length;
      console.log(`  ${j.node.name}: gi ${j.giStart}..${j.giStart + j.count - 1} → ${lines} 行`);
      return partFile;
    } catch (e) {
      console.log(`  ${j.node.name} 失败（gi ${j.giStart}，${j.count} 局）：${e.message.slice(0, 60)}`);
      return null;
    }
  }));

  // 合并（按局号段顺序拼接 = 等价单机顺序）
  const okParts = parts.filter(Boolean).sort();
  mkdirSync(dirname(GEN_OUT), { recursive: true });
  writeFileSync(GEN_OUT, '');
  for (const f of okParts) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(GEN_OUT, readFileSync(f));
  }
  for (const f of okParts) unlinkSync(f);
  try { require('node:fs').rmdirSync(tmpOut); } catch {}

  const rows = readFileSync(GEN_OUT, 'utf8').trim().split('\n').length;
  const sec = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`\n合并完成：${GEN_OUT}（${rows} 行，${okParts.length}/${jobs.length} 节点成功，用时 ${sec}s）`);
  console.log('注意：失败节点的局号段缺失，重跑需补段（可用 --gen-retry <giStart>:<count> 补，或整段重生成）。');
}


async function main() {
  if (PROBE_ONLY) return probe();
  if (GEN_MODE) return genMain();

  const hash = bundleHash();
  console.log(`集群跑分：${GAMES} 局 | tier${TIERS} | 引擎 ${ENGINE} | 代码 ${hash}`);
  const t0 = Date.now();

  // 在生产库 HCX 本机跑时，remote 节点 hcxbaiyefeng 指的是同一台机器：
  // 两个“节点”会并发写同一个 ~/gdcluster/<hash>，产生代码竞态与虚假胜率漂移。
  // 识别为自机时跳过该远端节点（本地节点仍跑，结果可复现）。
  const selfHost = os.hostname();
  const skipSelf = (n) => n.host === 'hcxbaiyefeng' && /xilong9|hcx/i.test(selfHost);
  if (skipSelf({ host: 'hcxbaiyefeng' })) console.log(`  注意：自机 ${selfHost} 跳过远端 hcxbaiyefeng 节点（避免同目录竞态）`);

  // 1) 同步代码
  const ready = [];
  for (const n of NODES) {
    if (skipSelf(n)) continue;
    try {
      const dir = await syncTo(n, hash);
      ready.push({ ...n, dir });
      console.log(`  ✓ ${n.name} 就绪`);
    } catch (e) {
      console.log(`  ✗ ${n.name} 跳过：${e.message.slice(0, 50)}`);
    }
  }
  if (!ready.length) return console.log('没有可用节点');

  // 2) 按权重切分
  const wsum = ready.reduce((a, n) => a + n.weight, 0);
  let assigned = 0;
  const jobs = ready.map((n, i) => {
    const count = i === ready.length - 1 ? GAMES - assigned : Math.round(GAMES * (n.weight / wsum));
    assigned += count;
    return { node: n, start: assigned - count, count };
  }).filter((j) => j.count > 0);

  // 3) 并行跑（每个节点内部再开 procs 个进程）
  const results = await Promise.all(jobs.map(async (j) => {
    try {
      const r = await runOn(j.node, j.node.dir, j.start, j.count);
      console.log(`  ${j.node.name}: ${j.count} 局 → ${r.lowWin}:${r.highWin} err=${r.errs}`);
      return r;
    } catch (e) {
      console.log(`  ${j.node.name} 失败：${e.message.slice(0, 60)}`);
      return null;
    }
  }));

  const ok = results.filter(Boolean);
  const total = ok.reduce((a, r) => a + r.games, 0);
  const low = ok.reduce((a, r) => a + r.lowWin, 0);
  const high = ok.reduce((a, r) => a + r.highWin, 0);
  const errs = ok.reduce((a, r) => a + r.errs, 0);
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  const [lo, hi] = TIERS.split(',');
  console.log(`\n每对 ${total} 局（集群 ${ok.length} 节点，用时 ${sec}s）`);
  console.log('对局            低档胜率   结果');
  console.log(`tier${lo} vs tier${hi}    ${(low / total * 100).toFixed(1)}%   ${low}:${high}  err=${errs}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
