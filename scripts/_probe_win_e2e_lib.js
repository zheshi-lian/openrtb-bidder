// scripts/_probe_win_e2e_lib.js — 给诊断脚本共用的「一次能成交的请求」（au_mw0wcvtwo1c688 + toys + geo US，计划 #238）
// 注意：会真实成交并扣费（约 ¥0.008/笔），带 x-test-write。服务端分段明细需 SSP_TIMING=3（关闭时不写）。
const fs = require('fs');
const path = require('path');
const http = require('http');
const root = path.resolve(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
module.exports = function winRequest(tag) {
  const body = JSON.stringify({
    id: 'tr-' + tag + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
    site: { domain: 'dellai.xyz', keywords: 'toys' },
    imp: [{ id: 'tr' + tag, native: {}, bidfloor: 0.5, ext: { cat: 'toys', ad_unit_id: 'au_mw0wcvtwo1c688', ad_type: 'native' } }],
    device: {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      ip: '127.0.0.1', geo: { country: 'US' },
    },
    user: {},
  });
  return new Promise((resolve, reject) => {
    const t0 = now();
    const req = http.request({
      host: '127.0.0.1', port: Number(env.PORT || 8080), path: '/ssp/bid', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-test-write': '1' },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const ms = now() - t0;
        let j = null; try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (e) {}
        resolve({ ms, status: res.statusCode, nbr: j && j.nbr, seats: j && j.seatbid ? j.seatbid.length : 0,
          cid: j && j.seatbid && j.seatbid[0] && j.seatbid[0].bid && j.seatbid[0].bid[0] && j.seatbid[0].bid[0].ext ? j.seatbid[0].bid[0].ext.cid : undefined });
      });
    });
    req.setTimeout(65000, () => req.destroy(new Error('请求 65 秒未返回')));
    req.on('error', reject); req.end(body);
  });
};
