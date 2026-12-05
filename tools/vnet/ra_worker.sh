#!/bin/bash
# 一个标注 worker：顺序处理一组抽屉，日志与输出按组命名。
# 用法: tools/vnet/ra_worker.sh <tag> <replays> <bucket1> [bucket2 ...]
TAG=$1; shift
REP=$1; shift
cd "$(dirname "$0")/../.." || exit 1
mkdir -p logs/vnet data/vnet/ra
for b in "$@"; do
  echo "[$(date +%H:%M:%S)] 开始抽屉 b$b（$REP 次重放）"
  OUT=data/vnet/ra/ra_b$b.jsonl
  if [ -s "$OUT" ]; then echo "  已有产出，跳过"; continue; fi
  # 先写临时文件，整抽屉跑完再改名 → 「文件在 = 完成」，中断不会留下半截被误判
  node tools/vnet/gen_rollout_averages.mjs --in data/vnet/games/b$b.jsonl \
    --shards 1 --shard 0 --replays "$REP" --out "$OUT.part" \
    --maxtime 100000 2>&1 | sed "s/^/[b$b] /"
  [ -s "$OUT.part" ] && mv "$OUT.part" "$OUT"
done
echo "[$(date +%H:%M:%S)] $TAG 全部完成"
touch "logs/vnet/done_$TAG"
