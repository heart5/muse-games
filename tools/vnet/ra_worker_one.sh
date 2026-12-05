#!/bin/bash
# 单抽屉 worker（集群调度器用）：跑完一个抽屉就退出；调度器 1 分钟内会派下一个。
# 用法: tools/vnet/ra_worker_one.sh <tag> <replays> <bucket>
TAG=$1; REP=$2; B=$3
cd "$(dirname "$0")/../.." || exit 1
mkdir -p logs/vnet data/vnet/ra
OUT=data/vnet/ra/ra_b$B.jsonl
[ -s "$OUT" ] && exit 0
# 认领标记刷新：让调度器知道这台机还活着
mkdir -p /root/hub 2>/dev/null
NODE="${NODE_BIN:-node}"
"$NODE" tools/vnet/gen_rollout_averages.mjs --in data/vnet/games/b$B.jsonl \
  --shards 1 --shard 0 --replays "$REP" --out "$OUT.part" \
  --maxtime 100000 >> "logs/vnet/w_$TAG.log" 2>&1
[ -s "$OUT.part" ] && mv "$OUT.part" "$OUT"
# 完成后释放认领（HUB 目录仅本机可见；远端通过标记文件通知本机 collect.sh 清理）
touch "$OUT.done"
exit 0
