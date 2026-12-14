// scripts/_q_one.js — 只读诊断：发 1 笔能成交的请求，打印完整响应（看反作弊给出的拦截原因）
'use strict';
const http = require('http'); const fs = require('fs'); const path = require('path');
const root = path.resolve(__dirname, '..'); const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
const body = JSON.stringify({ id: 'q1-' + Date.now().toString(36), site: { domain: 'dellai.xyz', keywords: 'toys' },
  imp: [{ id: 'q1', native: {}, bidfloor: 0.5, ext: { cat: 'toys', ad_unit_id: 'au_mw0wcvtwo1c688', ad_type: 'native' } }],
  device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', ip: '127.0.0.1', geo: { country: 'US' } }, user: {} });
const req = http.request({ host: '127.0.0.1', port: Number(env.PORT || 8080), path: '/ssp/bid', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-test-write': '1' } }, (res) => {
  const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => { const j = JSON.parse(Buffer.concat(c).toString('utf8')); if (j.seatbid && j.seatbid.length) j.seatbid[0].bid.forEach((b) => { b.adm = '<adm ' + String(b.adm || '').length + ' chars>'; }); console.log(JSON.stringify(j).slice(0, 900)); });
});
req.on('error', (e) => console.error(e.message)); req.end(body);
