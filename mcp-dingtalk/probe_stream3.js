/* 探针3：ticket 放 query 参数连接 */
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
  const { endpoint, ticket } = j;
  const url = endpoint + '?ticket=' + encodeURIComponent(ticket);
  console.log('connecting:', url.slice(0, 80) + '…');
  const ws = new WebSocket(url);
  ws.onopen = () => { console.log('[ws] connected'); };
  ws.onmessage = (ev) => console.log('[ws] frame:', String(ev.data).slice(0, 500));
  ws.onerror = (e) => console.log('[ws] error', e.message || e.error || e);
  ws.onclose = (e) => console.log('[ws] closed', e.code, e.reason);
  setTimeout(() => { console.log('done'); process.exit(0); }, 12000);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
