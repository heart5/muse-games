// 按行哈希切分数据集（批处理用；一次读、多路写，避免把大文件传多份）
// 用法: node tools/vnet/split_dataset.mjs data/selfplay_t3.jsonl data/vnet/t3 4 [maxGame]
import { createReadStream, createWriteStream, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [IN, OUT_PREFIX, N_STR, MAXG_STR] = process.argv.slice(2);
const N = Number(N_STR || 4);
const MAXG = Number(MAXG_STR || 0);
mkdirSync(OUT_PREFIX, { recursive: true });
const outs = [];
for (let i = 0; i < N; i++) outs.push(createWriteStream(`${OUT_PREFIX}_s${i}.jsonl`));
let rows = 0, kept = 0;
const hash = (s) => {
  let h = 0;
  for (let k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) | 0;
  return ((h % N) + N) % N;
};
const rl = createInterface({ input: createReadStream(IN), crlfDelay: Infinity });
for await (const line of rl) {
  if (!line.trim()) continue;
  rows++;
  const gid = /"gameId":"([^"]+)"/.exec(line)?.[1];
  if (!gid) continue;
  if (MAXG && Number(gid.slice(1)) >= MAXG) continue;
  kept++;
  outs[hash(gid)].write(line.endsWith('\n') ? line : line + '\n');
}
for (const o of outs) o.end();
console.log(JSON.stringify({ rows, kept, shards: N }));
