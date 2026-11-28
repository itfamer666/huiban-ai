# 会伴 · 部署指南（腾讯云轻量服务器）

## 包内容
- `index.html` — 前端应用（移动端优先）
- `server/` — Node 后端（静态托管 + 腾讯云 ASR 代理 + LLM 代理）
- `deploy/setup.sh` — 服务器一键安装脚本
- `deploy/Caddyfile` — HTTPS 自动证书配置模板

## 步骤

### 1. 上传到服务器（本地执行）
```bash
scp huiban-deploy.zip root@<服务器IP>:/opt/
ssh root@<服务器IP> "mkdir -p /opt/huiban && cd /opt/huiban && (command -v unzip || apt-get install -y unzip) >/dev/null 2>&1; unzip -o /opt/huiban-deploy.zip && ls"
```
> 解压后应看到 `index.html`、`server/`、`deploy/`。

### 2. 一键安装（服务器上执行）
```bash
cd /opt/huiban && bash deploy/setup.sh
```

### 3. 填密钥 `/opt/huiban/server/.env`
| 变量 | 获取位置 | 示例 |
|---|---|---|
| SECRET_ID / SECRET_KEY | 腾讯云控制台 → 访问管理 CAM → API 密钥管理 | — |
| ASR_ENGINE | 需先在控制台开通「语音识别」 | 16k_zh |
| LLM_BASE_URL / LLM_API_KEY / LLM_MODEL | 混元控制台（免费）或 platform.deepseek.com | `https://api.hunyuan.cloud.tencent.com/v1` / `hunyuan-lite` |

填完重启：`pm2 restart huiban`，确认 `curl -s http://localhost:8788/api/config` 返回 `{"asr":true,"llm":true}`。

### 4. HTTPS（手机麦克风必需）
域名 A 记录解析到服务器 IP 后：
```bash
apt install -y debian-keyring && apt install -y caddy-debian-keyring --allow-unauthenticated
apt install -y caddy
cp /opt/huiban/deploy/Caddyfile /etc/caddy/Caddyfile
# 编辑把 your-domain.com 换成真实域名
systemctl restart caddy
```
防火墙/安全组放行 80、443。无域名临时方案：`scp` 后用 `ssh -L 8443:localhost:8788 root@服务器IP`，电脑访问 `https://localhost:8443` 需自签证书，不推荐真机测试。

### 5. 验证
手机浏览器打开 `https://你的域名` → 现场会议 → 开始聆听现场 → 允许麦克风 → 说「上线时间要多久？」→ 应出现实时转写与 AI 回答。

## 常见问题
- **无麦克风弹窗**：必须是 HTTPS（或 localhost）
- **ASR 签名错误**：核对 .env 密钥、确认已开通语音识别服务
- **国内 Chrome 现场模式无转写且未配 ASR**：属预期，Web Speech 依赖 Google，请配置 ASR 走云端
- **端口**：Node 8788（仅本机），对外走 Caddy 443
