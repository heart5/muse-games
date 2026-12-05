#!/usr/bin/env bash
# Muse Games 部署脚本
set -euo pipefail

APP_DIR="$HOME/Codebase/muse-games"
PORT=7001
SERVICE_NAME="muse-games"

echo "==> 检查目录"
cd "$APP_DIR"

echo "==> 安装依赖"
if [ ! -d node_modules ]; then
  npm install --no-audit --no-fund
fi

echo "==> 创建 systemd 服务"
sudo tee /etc/systemd/system/${SERVICE_NAME}.service > /dev/null <<EOF
[Unit]
Description=Muse Games Server
After=network.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$APP_DIR
ExecStart=/usr/local/bin/node $APP_DIR/platform/server.js
Restart=always
RestartSec=3
Environment=NODE_ENV=production
Environment=PORT=$PORT
Environment=JWT_SECRET=$(openssl rand -hex 32)
StandardOutput=append:/var/log/${SERVICE_NAME}.log
StandardError=append:/var/log/${SERVICE_NAME}.log

[Install]
WantedBy=multi-user.target
EOF

echo "==> 启动服务"
sudo systemctl daemon-reload
sudo systemctl enable ${SERVICE_NAME}
sudo systemctl restart ${SERVICE_NAME}
sleep 2
sudo systemctl status ${SERVICE_NAME} --no-pager | head -12

echo "==> 健康检查"
curl -s http://127.0.0.1:${PORT}/api/health || echo "健康检查失败"
