# 会伴 · AI Meeting Copilot

移动端优先的 AI 会议智能体原型：以参会者身份入会，实时听会转写、随时秒级应答，散会即成纪要。

## 功能

- **双模式入会**：线上会议（飞书/腾讯会议链接接入演示）· 现场会议（真实麦克风拾音）
- **实时转写字幕流**：说话人高亮、时间戳、自动滚动
- **AI 实时应答**：语音/文字提问自动检测 → 结合会议上下文作答（打字机流式呈现）
- **会后纪要**：摘要、要点、决策、行动项、问答回顾，LLM 自动生成
- **优雅降级**：未配置云端密钥时自动回退演示模式，全功能可体验

## 架构

| 组件 | 说明 |
|---|---|
| `index.html` | 前端单文件应用，零框架依赖 |
| `server/server.js` | Node 后端：静态托管 + 腾讯云实时 ASR WebSocket 代理 + OpenAI 兼容 LLM 代理 |

真实链路：浏览器 `getUserMedia` → PCM 16k 推流 → 后端签名代理 → 腾讯云 ASR → 转写回传 → 提问检测 → LLM 应答/纪要。密钥仅存服务端 `.env`。

## 快速开始

```bash
# 演示模式（无需任何密钥）
cd server && npm install && node server.js
# 打开 http://localhost:8788

# 真实模式：复制 server/.env.example 为 server/.env，填入腾讯云 ASR 与 LLM 密钥
```

## 部署

见 [DEPLOY.md](DEPLOY.md)：腾讯云轻量服务器 + Caddy 自动 HTTPS（手机麦克风需要 HTTPS 环境）。

## License

MIT
