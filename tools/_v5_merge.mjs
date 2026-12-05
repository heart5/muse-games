// 合并 v5 分布式诊断分片，按进度桶统计 tier5 决策的领先度与 source。
// 用法: node tools/_v5_merge.mjs shard1.jsonl shard2.jsonl ...
import { readFileSync } from 'node:fs';
const files = process.argv.slice(2);
const rows = [];
for (const f of files) {
  for (const line of readFileSync(f, 'utf8').trim().split('\n')) {
    if (!line) continue;
    try { rows.push(JSON.parse(line)); } catch { /* skip */ }
  }
}
// 按 (seed,swap) 分组，按 step 排序
const games = new Map();
for (const r of rows) {
  const key = `${r.seed}-${r.swap}`;
  if (!games.has(key)) games.set(key, { decisions: [], end: null });
  const g = games.get(key);
  if (r.event === 'gameEnd') g.end = r;
  else g.decisions.push(r);
}
let wins = 0;
const byBucket = { open: {n:0,leadSum:0,dLeadSum:0,turnNeg:0,turnPos:0}, mid:{n:0,leadSum:0,dLeadSum:0,turnNeg:0,turnPos:0}, end:{n:0,leadSum:0,dLeadSum:0,turnNeg:0,turnPos:0} };
const sourceStats = new Map();
for (const [key, g] of games) {
  if (g.end?.firstTier === 5) wins++;
  const ds = g.decisions.sort((a,b)=>a.step-b.step);
  const L = ds.length;
  for (let i=0;i<ds.length;i++) {
    const d = ds[i];
    if (d.tier !== 5) continue;
    const p = L ? i / L : 0;
    const b = p < 0.25 ? 'open' : p < 0.75 ? 'mid' : 'end';
    const bucket = byBucket[b];
    bucket.n++; bucket.leadSum += d.lead; bucket.dLeadSum += d.leadAfter - d.lead;
    if (d.lead >= 0 && d.leadAfter < 0) bucket.turnNeg++;
    if (d.lead < 0 && d.leadAfter >= 0) bucket.turnPos++;
    const e = sourceStats.get(d.source) || {n:0,dSum:0};
    e.n++; e.dSum += d.leadAfter - d.lead;
    sourceStats.set(d.source, e);
  }
}
console.log(`局数 ${games.size}，tier5 头游 ${wins} (${(100*wins/games.size).toFixed(1)}%)`);
console.log('\n=== tier5 决策分阶段（open<25%, mid 25-75%, end>75%）');
for (const [k,b] of Object.entries(byBucket)) {
  console.log(`  ${k.padEnd(5)} n=${String(b.n).padStart(5)}  平均领先度 ${(b.leadSum/b.n).toFixed(3)}  平均Δ ${(b.dLeadSum/b.n).toFixed(3)}  领先→落后 ${b.turnNeg}  落后→领先 ${b.turnPos}`);
}
// 按胜负分组的领先度曲线（对齐附录 B）
for (const wantWin of [true, false]) {
  const curve = {};
  const counter = {};
  for (const [key, g] of games) {
    if ((g.end?.firstTier === 5) !== wantWin) continue;
    const ds = g.decisions.sort((a,b)=>a.step-b.step);
    for (let p=0;p<1;p+=0.01) {
      const idx = Math.min(ds.length-1, Math.floor(ds.length*p));
      if (idx<0) continue;
      const d = ds[idx];
      const pk = p.toFixed(2);
      curve[pk]=(curve[pk]||0)+(d.lead||0);
      counter[pk]=(counter[pk]||0)+1;
    }
  }
  console.log(`\n=== tier5 ${wantWin?'胜局':'负局'} 领先度曲线（手数差，正=领先）`);
  for (const p of ['0.10','0.25','0.50','0.75','0.90']) {
    console.log(`  ${p}: ${counter[p]?(curve[p]/counter[p]).toFixed(3):'-'}`);
  }
}
console.log('\n=== tier5 决策 source 统计');
for (const [s,e] of [...sourceStats.entries()].sort((a,b)=>b[1].n-a[1].n)) {
  console.log(`  ${s.padEnd(14)} ${String(e.n).padStart(5)} 次  平均Δ ${(e.dSum/e.n).toFixed(3)}`);
}
