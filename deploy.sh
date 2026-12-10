#!/usr/bin/env bash
# Muse Games 生产发布（pull 式，2026-12-10 B-005 重接 GitHub 后启用）
# 用法：在 HCX 生产机 ~/Codebase/muse-games 下执行 bash deploy.sh
# 前置：工作区必须干净（本脚本会先核对）；不跑 npm install；不碰 7002 测试实例。
set -euo pipefail

APP_DIR="$HOME/Codebase/muse-games"
PORT=7001
SERVICE_NAME="muse-games"

echo "==> 检查目录与工作区"
cd "$APP_DIR"
if [ -n "$(git status --porcelain)" ]; then
  echo "工作区有未提交改动，先处理再发布，已中止" >&2
  exit 1
fi
git fetch origin main
LOCAL=$(git rev-parse HEAD)
REMOTE=$(git rev-parse FETCH_HEAD)
if [ "$LOCAL" = "$REMOTE" ]; then
  echo "已是最新：$LOCAL（跳过 pull / 重启）"
else
  echo "==> 更新代码 $LOCAL -> $REMOTE"
  git merge --ff-only FETCH_HEAD
  echo "==> 重启服务（会打断进行中的对局，低峰期执行）"
  sudo systemctl restart "$SERVICE_NAME"
  sleep 2
fi

echo "==> 健康检查"
curl -fsS "http://127.0.0.1:${PORT}/api/health" || { echo "健康检查失败" >&2; exit 1; }
echo
echo "==> 当前 HEAD: $(git rev-parse --short HEAD)"

echo "==> 端到端验证（公网入口 + 版本号 + 缓存头 + 健康）"
node "$APP_DIR/tools/verify_deploy.mjs" https://muse.xilong9.com
