/*
 * 会伴后端（单文件，仅依赖 ws）
 * 职责：
 *  1. 静态托管前端（项目根目录的 index.html）
 *  2. /ws/asr   浏览器 <-> 腾讯云实时语音识别 WebSocket 代理（密钥不落前端）
 *  3. /api/chat 与 /api/summary  LLM 代理（OpenAI 兼容接口）
 *  4. /api/config 告知前端 ASR/LLM 是否已配置
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

/* ---------- 配置：环境变量优先，其次 server/.env ---------- */
function loadEnv() {
  const p = path.join(__dirname, '.env');
  if (!fs.existsSync(p)) return;
  fs.readFileSync(p, 'utf8').split('\n').forEach(line => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) {
      let v = m[2].trim();
      // 兼容手写引号与意外空格（避免密钥被污染导致 401）
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      process.env[m[1]] = v;
    }
  });
}
loadEnv();

const CFG = {
  port: Number(process.env.PORT || 8788),
  appId: String(process.env.APP_ID || '').trim(),
  secretId: process.env.SECRET_ID || '',
  secretKey: process.env.SECRET_KEY || '',
  asrEngine: process.env.ASR_ENGINE || '16k_zh',
  llmBase: (process.env.LLM_BASE_URL || '').replace(/\/$/, ''),
  llmKey: process.env.LLM_API_KEY || '',
  llmModel: process.env.LLM_MODEL || ''
};
const ASR_READY = !!(CFG.secretId && CFG.secretKey && CFG.appId);
const LLM_READY = !!(CFG.llmBase && CFG.llmKey && CFG.llmModel);

/* ---------- 静态文件 ---------- */
const STATIC_ROOT = path.join(__dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function serveStatic(req, res) {
  let urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.normalize(path.join(STATIC_ROOT, urlPath));
  if (!file.startsWith(STATIC_ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not Found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(buf);
  });
}

/* ---------- JSON body helper ---------- */
function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}
function sendJson(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

/* ---------- LLM 调用（OpenAI 兼容） ---------- */
async function chat(messages, maxTokens) {
  const resp = await fetch(CFG.llmBase + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + CFG.llmKey },
    body: JSON.stringify({ model: CFG.llmModel, messages, temperature: 0.4, max_tokens: maxTokens || 1200 })
  });
  if (!resp.ok) throw new Error('LLM HTTP ' + resp.status + ' ' + (await resp.text()).slice(0, 300));
  const data = await resp.json();
  const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) throw new Error('LLM empty response');
  return content.trim();
}

function transcriptContext(utterances, limit) {
  return (utterances || []).slice(-(limit || 40)).map((u, i) => (i + 1) + '. ' + (typeof u === 'string' ? u : u.text)).join('\n');
}

/* ---------- HTTP 路由 ---------- */
const requestHandler = async (req, res) => {
  try {
    if (req.url === '/api/config') {
      return sendJson(res, 200, { asr: ASR_READY, llm: LLM_READY, asrEngine: CFG.asrEngine });
    }

    if (req.url === '/api/chat' && req.method === 'POST') {
      if (!LLM_READY) return sendJson(res, 503, { error: 'LLM 未配置' });
      const { question, context } = await readJson(req);
      if (!question) return sendJson(res, 400, { error: '缺少 question' });
      const messages = [
        { role: 'system', content: '你是会议中的AI幕僚「会伴」。基于会议转写上下文，简洁直接地回答问题：先给结论，再给1-3条依据，控制在250字内。上下文没有的信息，明确说明并给出业界通行做法。使用中文。' },
        { role: 'user', content: '【近期会议转写】\n' + (transcriptContext(context) || '（暂无）') + '\n\n【问题】' + question }
      ];
      const answer = await chat(messages);
      return sendJson(res, 200, { answer });
    }

    if (req.url === '/api/summary' && req.method === 'POST') {
      if (!LLM_READY) return sendJson(res, 503, { error: 'LLM 未配置' });
      const { title, utterances, qa } = await readJson(req);
      const messages = [
        { role: 'system', content: '你是会议纪要引擎。只输出JSON，不要任何解释或代码块标记。格式：{"lead":"80字内摘要","points":["要点"],"decisions":["决策"],"actions":[{"t":"事项","who":"负责人","due":"时间"}],"qa":[{"q":"问题","a":"结论"}]}。内容必须来自转写，无法判断的字段给空数组。' },
        { role: 'user', content: '会议：' + (title || '现场会议') + '\n【转写】\n' + transcriptContext(utterances, 200) + '\n【AI问答记录】\n' + (qa || []).map(x => '问：' + x.q + '\n答：' + x.a).join('\n') }
      ];
      let raw = await chat(messages, 2000);
      raw = raw.replace(/^```json\s*|```$/g, '').trim();
      let parsed;
      try { parsed = JSON.parse(raw); } catch (e) {
        const m = raw.match(/\{[\s\S]*\}/);
        if (m) parsed = JSON.parse(m[0]);
      }
      if (!parsed || !parsed.lead) return sendJson(res, 502, { error: 'LLM 纪要格式异常', raw: raw.slice(0, 500) });
      return sendJson(res, 200, parsed);
    }

    return serveStatic(req, res);
  } catch (e) {
    return sendJson(res, 500, { error: String(e.message || e) });
  }
};

const servers = [http.createServer(requestHandler)];

/* ---------- 可选 HTTPS（自签证书）：手机麦克风必需安全上下文 ----------
 * 生成：openssl req -x509 -newkey rsa:2048 -keyout key.pem -out cert.pem -days 3650 -nodes -subj "/CN=<服务器IP>"
 */
if (fs.existsSync(path.join(__dirname, 'cert.pem')) && fs.existsSync(path.join(__dirname, 'key.pem'))) {
  try {
    const https = require('https');
    const tls = https.createServer(
      { cert: fs.readFileSync(path.join(__dirname, 'cert.pem')), key: fs.readFileSync(path.join(__dirname, 'key.pem')) },
      requestHandler
    );
    tls.listen(Number(process.env.TLS_PORT || 8443));
    servers.push(tls);
    console.log('  HTTPS: https://0.0.0.0:' + (Number(process.env.TLS_PORT) || 8443) + '（自签证书，浏览器首次访问需手动信任）');
  } catch (e) { console.log('  HTTPS 启用失败: ' + e.message); }
}

/* ---------- 腾讯云实时ASR签名（HMAC-SHA1） ----------
 * 官方格式：wss://asr.cloud.tencent.com/asr/v2/{appid}?{参数按字典序}
 * 签名原文 = "asr.cloud.tencent.com/asr/v2/{appid}?{排序后的参数串}"（不含 scheme，不含 signature）
 */
function asrSignedUrl() {
  const ts = Math.floor(Date.now() / 1000);
  const q = {
    engine_model_type: CFG.asrEngine,
    expired: ts + 3600,
    needvad: 1,
    nonce: Math.floor(Math.random() * 1e9),
    secretid: CFG.secretId,
    timestamp: ts,
    voice_format: 1            // PCM
  };
  const sorted = Object.keys(q).sort().map(k => k + '=' + encodeURIComponent(q[k])).join('&');
  const signSrc = 'asr.cloud.tencent.com/asr/v2/' + CFG.appId + '?' + sorted;
  const signature = crypto.createHmac('sha1', CFG.secretKey).update(signSrc).digest('base64');
  return 'wss://asr.cloud.tencent.com/asr/v2/' + CFG.appId + '?' + sorted + '&signature=' + encodeURIComponent(signature);
}

/* ---------- WebSocket：/ws/asr 双向代理（HTTP/HTTPS 各挂一份） ---------- */
function asrGateway(client) {
  if (!ASR_READY) {
    client.send(JSON.stringify({ code: -1, message: 'ASR 未配置' }));
    return client.close();
  }
  const WS = require('ws');
  const upstream = new WS(asrSignedUrl());
  let ready = false;
  const pending = [];

  upstream.on('open', () => console.log('[asr] upstream open'));
  upstream.on('message', (buf) => {
    const text = buf.toString();
    if (!ready) {
      try { if (JSON.parse(text).code === 0) ready = true; } catch (e) {}
      if (ready) pending.forEach(b => upstream.send(b));
      pending.length = 0;
    }
    if (client.readyState === WS.OPEN) client.send(text);
  });
  upstream.on('error', (e) => {
    if (client.readyState === WS.OPEN) client.send(JSON.stringify({ code: -2, message: 'ASR上游错误: ' + e.message }));
  });
  upstream.on('close', (code, reason) => {
    if (client.readyState === WS.OPEN) {
      client.send(JSON.stringify({ code: -3, message: 'ASR连接关闭 ' + code + ' ' + (reason || '') }));
      client.close();
    }
  });

  client.on('message', (data, isBinary) => {
    if (!isBinary) return;
    if (ready) upstream.send(data);
    else pending.push(data);
  });
  client.on('close', () => { try { upstream.close(); } catch (e) {} });
}
servers.forEach(s => new WebSocketServer({ server: s, path: '/ws/asr' }).on('connection', asrGateway));

servers[0].listen(CFG.port, () => {
  console.log('会伴服务已启动 http://0.0.0.0:' + CFG.port);
  console.log('  ASR: ' + (ASR_READY ? '已配置 (' + CFG.asrEngine + ')' : '未配置（将使用浏览器内置识别/演示模式）'));
  console.log('  LLM: ' + (LLM_READY ? '已配置 (' + CFG.llmModel + ')' : '未配置（将使用演示应答）'));
});
