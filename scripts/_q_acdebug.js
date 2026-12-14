// scripts/_q_acdebug.js — 只读：查看反作弊调试接口（当前计数器），令牌从 .env 读、不打印
'use strict';
const http = require('http'); const fs = require('fs'); const path = require('path');
const root = path.resolve(__dirname, '..'); const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
const req = http.request({ host: '127.0.0.1', port: Number(env.PORT || 8080), path: '/api/anticheat/debug', method: 'GET', headers: { authorization: 'Bearer ' + (env.ADMIN_TOKEN || '') } }, (res) => {
  const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { let j = null; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch (e) {} console.log('status', res.statusCode); if (j) console.log(JSON.stringify(j, (k, v) => (typeof v === 'string' && v.length > 160 ? v.slice(0, 160) + '…' : v), 1).slice(0, 2600)); else console.log(Buffer.concat(c).toString('utf8').slice(0, 300)); });
});
req.on('error', (e) => console.error(e.message)); req.end();
