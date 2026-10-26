// 临时：看 /api/ltv/revenue-summary 的真实返回结构
const fs = require('fs');
const path = require('path');
const ROOT = __dirname;
try {
  for (const line of fs.readFileSync(path.join(ROOT, '.env'), 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) {}
process.env.NODE_ENV = process.env.NODE_ENV || 'development';
const security = require(path.join(ROOT, 'security.js'));
const TOKEN = security.issueToken({ username: 'admin', type: 'admin', scope: '*' });
const A = 'AppLink 自营投放';
(async () => {
  const r = await fetch('http://127.0.0.1:8080/api/ltv/revenue-summary?advertiser=' + encodeURIComponent(A) + '&days=90',
    { headers: { Authorization: 'Bearer ' + TOKEN } });
  const j = await r.json().catch(() => ({}));
  console.log('status', r.status);
  console.log(JSON.stringify(j, null, 1).slice(0, 900));
})();
