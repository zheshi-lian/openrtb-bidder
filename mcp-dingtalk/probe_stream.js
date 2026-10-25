/* 探测钉钉机器人 Stream 长连接通道是否可用 */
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
      ua: 'family-homework-probe/1.0', subscriptions: [{ type: 'EVENT', topic: '*' }],
    }),
  });
  console.log('HTTP ' + r.status);
  console.log((await r.text()).slice(0, 800));
})().catch(e => console.error('ERR', e.message));
