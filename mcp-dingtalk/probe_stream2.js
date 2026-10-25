/* 探测 Stream 协议：连接 → 注册帧 → 看服务端推什么 */
const fs = require('fs');
const path = require('path');
const ENV_FILE = path.join(__dirname, '.env');
const ENV = {};
for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m || line.trim().startsWith('#')) continue;
  ENV[m[1]] = m[2].replace(/^["']|["']$/g, '');
}

(async () => {
  const r = await fetch('https://api.dingtalk.com/v1.0/gateway/connections/open', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      clientId: ENV.DINGTALK_APPKEY, clientSecret: ENV.DINGTALK_APPSECRET,
      ua: 'family-homework-probe/1.0',
      subscriptions: [{ type: 'EVENT', topic: '*' }, { type: 'CALLBACK', topic: '/v1.0/im/bot/messages/get' }],
    }),
  });
  const j = await r.json();
  console.log('open =>', JSON.stringify(j).slice(0, 300));
  const { endpoint, ticket } = j;
  const ws = new WebSocket(endpoint);
  const log = (...a) => console.log('[ws]', ...a);
  ws.onopen = () => {
    log('connected');
    // 注册帧：data = ticket 原样
    ws.send(JSON.stringify({ code: 1, headers: { host: new URL(endpoint).host }, message: '', data: ticket }));
    log('register frame sent');
  };
  ws.onmessage = (ev) => {
    const t = typeof ev.data === 'string' ? ev.data : '[binary ' + (ev.data && ev.data.length) + 'B]';
    log('frame:', t.slice(0, 600));
    // 尝试按 SDK 惯例回 ack
    try {
      const f = JSON.parse(t);
      if (f && f.headers && f.headers.messageId) {
        ws.send(JSON.stringify({ code: f.code || 2, headers: f.headers, message: 'OK', data: '' }));
        log('acked messageId=' + f.headers.messageId);
      }
    } catch (e) {}
  };
  ws.onerror = (e) => log('error', e.message || e);
  ws.onclose = (e) => log('closed', e.code, e.reason);
  setTimeout(() => { log('15s 探针结束'); try { ws.close(); } catch (e) {} process.exit(0); }, 15000);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
