// 把数据集按 gameId 拆成 N 个抽屉，每个抽屉一个文件、内含整数个完整局。
// 目的：gen_rollout_averages 每个 worker 只需顺序扫描自己的文件，
// 不再逐行对 1.2GB 大文件做「读 + 哈希 + 丢弃」的空转。
//
// 用法: node tools/vnet/bucket_games.mjs --in data/selfplay_t3.jsonl --out data/vnet/games \
//        --buckets 48 --maxline 6000
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';

const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const IN = arg('in', 'data/selfplay_t3.jsonl');
const OUT = arg('out', 'data/vnet/games');
const BUCKETS = Number(arg('buckets', 48));
const MAXG = Number(arg('maxgame', 0));      // 0 = 全部

mkdirSync(OUT, { recursive: true });
const streams = [];
for (let i = 0; i < BUCKETS; i++) streams.push(createWriteStream(join(OUT, `b${i}.jsonl`)));

const rl = createInterface({ input: createReadStream(IN), crlfDelay: Infinity });
let curGi = -1, cur = [], rows = 0;
const counts = new Array(BUCKETS).fill(0);
let lastGi = -1;

const flush = () => {
  if (curGi < 0 || !cur.length) return;
  const b = curGi % BUCKETS;
  streams[b].write(cur.join('\n') + '\n');
  counts[b] += cur.length;
};
for await (const line of rl) {
  if (!line.trim()) continue;
  const gi = Number((/"gameId":"g(\d+)"/.exec(line) || [])[1]);
  if (!Number.isFinite(gi)) continue;
  if (MAXG && gi >= MAXG) break;
  if (gi !== curGi) {
    flush();
    cur = [];
    curGi = gi;
  }
  cur.push(line);
  rows++;
  lastGi = gi;
}
flush();
await Promise.all(streams.map((s) => new Promise((r) => s.end(r))));
console.log(JSON.stringify({ rows, games: lastGi + 1, buckets: BUCKETS, minRows: Math.min(...counts), maxRows: Math.max(...counts) }));
