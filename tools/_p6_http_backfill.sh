#!/bin/bash
# 从 P6 HTTP server 下载分片（ssh 损坏时的备用通道）
# P6 上先执行: cd ~/gdcluster/50be285fd7cd && python3 -m http.server 8899
set -e
BASE=http://192.168.60.16:8899
for f in gen_part_tmp.jsonl seg_p6_resume.jsonl; do
  echo "下载 $f ..."
  wget -q --timeout=20 --tries=3 -O /tmp/p6_http_${f} ${BASE}/${f}
  echo "  $(wc -l < /tmp/p6_http_${f}) 行"
done
echo "下载完成，运行合并脚本..."
cd /root/workspace/life/muse-games
node tools/_p6_http_backfill.mjs data/selfplay_bc_10k.jsonl
