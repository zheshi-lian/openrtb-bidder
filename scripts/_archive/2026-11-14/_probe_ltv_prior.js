// _probe_ltv_prior.js —— 价值先验的线上链路探针（测试态，零金额记账）
// 用法：
//   node _probe_ltv_prior.js                 # 打 8080，打印一次竞价的估值/先验字段
//   BASE=http://127.0.0.1:8099 node _probe_ltv_prior.js
'use strict';
const fs = require('fs');
const path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (!m || line.trim().startsWith('#')) continue;
  if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');

(async () => {
  const BASE = process.env.BASE || 'http://127.0.0.1:8080';
  const db = await mysql.createPool({
    host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime',
    database: 'zhuque', connectionLimit: 2,
  });
  const rows = (r) => (Array.isArray(r) ? r[0] : r);
  const [u] = rows(await db.query(
    "SELECT u.ad_unit_id, COUNT(w.id) n FROM ad_units u LEFT JOIN bid_win_log w ON w.ad_unit_id=u.ad_unit_id AND w.created_at>NOW()-INTERVAL 7 DAY WHERE u.publisher='dellai.xyz' AND u.format='native' AND u.status=1 GROUP BY u.ad_unit_id ORDER BY n DESC LIMIT 1"));
  await db.end();
  if (!u) throw new Error('库里没有可用 native 版位');

  const reqId = 'probe_prior_' + Date.now();
  const body = {
    id: reqId,
    ext: { test: true },
    site: { domain: 'dellai.xyz', page: 'https://dellai.xyz/tool/writing-assistant.html', keywords: 'tools' },
    imp: [{ id: 'imp-' + reqId, tagid: u.ad_unit_id, bidfloor: 0, ext: { cat: 'tools', ad_type: 'native' } }],
    device: {
      ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      ip: '223.104.3.11', os: 'Windows', w: 1440, h: 900, geo: { country: 'CN' }, devicetype: 2,
    },
  };
  const r = await fetch(BASE + '/ssp/bid', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '223.104.3.11', 'x-test-mode': '1' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  const seat = j.seatbid && j.seatbid[0];
  const bid = (seat && seat.bid && seat.bid[0]) || null;
  const out = {
    http: r.status,
    filled: !!bid,
    req_id: reqId,
    ad_unit: u.ad_unit_id,
    price: bid ? bid.price : null,
    cid: bid && bid.ext ? bid.ext.cid : null,
    goal: bid && bid.ext ? bid.ext.bid_basis : null,
    pltv_micros: bid && bid.ext ? bid.ext.pltv_micros : null,
    pltv_source: bid && bid.ext ? bid.ext.pltv_source : null,
    pltv_prior: bid && bid.ext ? bid.ext.pltv_prior : null,
    pltv_prior_shadow: bid && bid.ext ? bid.ext.pltv_prior_shadow : null,
    noprice_reason: !bid ? (j.nbr || j.ext || null) : null,
  };
  console.log(JSON.stringify(out, null, 2));
})();
