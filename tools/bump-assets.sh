#!/usr/bin/env bash
# 部署前必跑：升级 public/index.html 里的静态资源版本号。
#
# 背景：public/ 下的 JS/CSS 走 Cache-Control: public, max-age=86400（24 小时长缓存），
# 只有 index.html 是 no-cache。前端改了代码若不升版本号，浏览器/Cloudflare 会继续
# 用旧缓存，表现为「部署了但看不到新界面」（2026-12-03 踩过：v2 引擎选项不显示）。
#
# 用法：
#   tools/bump-assets.sh           # 改本机 index.html
#   tools/bump-assets.sh --check   # 只检查当前版本号，不修改
#
# 规矩（2026-12-03 确立）：任何改了 public/ 下 js/css 的部署，必须先跑本脚本。
set -euo pipefail

cd "$(dirname "$0")/.."
IDX=public/index.html

if [ ! -f "$IDX" ]; then
  echo "找不到 $IDX" >&2
  exit 1
fi

CUR=$(grep -oE '(app|account-ui|email-ui)\.js\?v=[0-9]+' "$IDX" | head -1 | grep -oE '[0-9]+$' || true)

if [ "${1:-}" = "--check" ]; then
  echo "当前资源版本号: ${CUR:-<未找到>}"
  exit 0
fi

NEW=$(date +%s%3N)

# 只替换版本号数字，保留 ?v= 结构
sed -i -E "s/\?v=[0-9]+/?v=$NEW/g" "$IDX"

echo "资源版本号升级: ${CUR:-<无>} → $NEW"
echo "受影响引用："
grep -oE '(src|href)="[^"?]+\?v=[0-9]+"' "$IDX" | sed 's/^/  /'
echo
echo "下一步：同步 index.html 到目标环境并重启服务。"
