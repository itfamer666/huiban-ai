#!/usr/bin/env bash
# 在腾讯云服务器上以 root 执行：bash setup.sh
set -e

echo "==> 1/4 安装 Node.js 20"
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -c2-3)" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "==> 2/4 安装依赖"
cd /opt/huiban/server
npm install --omit=dev

echo "==> 3/4 生成配置文件（请填写密钥后重跑本脚本或手动启动）"
[ -f .env ] || cp .env.example .env && echo "请编辑 /opt/huiban/server/.env 填入 SECRET_ID / SECRET_KEY / LLM_*"

echo "==> 4/4 常驻运行"
command -v pm2 >/dev/null 2>&1 || npm install -g pm2
pm2 delete huiban 2>/dev/null || true
pm2 start server.js --name huiban
pm2 save
pm2 startup systemd -u root --hp /root >/dev/null 2>&1 || true

echo ""
echo "完成。检查状态: pm2 status && pm2 logs huiban --lines 20"
echo "本地验证: curl -s http://localhost:8788/api/config"
