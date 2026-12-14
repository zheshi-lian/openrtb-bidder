// scripts/_verify_deferred_logs.js — 验证：挪到「响应发出之后」写的两条留痕，在长连接（keep-alive）下也会落库
// 成交路径把「各需求方出价留痕 bid_bid_log / 询价耗时 net_bid_request」改成了响应后再写（它们不等结果，
// 原先会和成交关键段抢数据库连接）。触发点是响应的 close 事件——媒体/交易所通常复用同一条 TCP 连接，
// 这里用一条 keep-alive 连接连发 3 笔，再回库核对每个请求号都有留痕。
// 用法：node scripts/_verify_deferred_logs.js   （真实成交 3 次，约 ¥0.024）
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const mysql = require('mysql2/promise');
const root = path.resolve(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const winBody = (id, impId) => JSON.stringify({
  id, site: { domain: 'dellai.xyz', keywords: 'toys' },
  imp: [{ id: impId, native: {}, bidfloor: 0.5, ext: { cat: 'toys', ad_unit_id: 'au_mw0wcvtwo1c688', ad_type: 'native' } }],
  device: { ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', ip: '127.0.0.1', geo: { country: 'US' } },
  user: {},
});
function post(agent, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(env.PORT || 8080), path: '/ssp/bid', method: 'POST', agent,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-test-write': '1' } }, (res) => {
      const c = []; res.on('data', (d) => c.push(d));
      res.on('end', () => {
        let j = null; try { j = JSON.parse(Buffer.concat(c).toString('utf8')); } catch (e) {}
        if (j && j.ext && j.ext.anticheat) return reject(new Error('请求被反作弊限流（nbr=3），没走到成交路径 —— 与被测代码无关'));
        resolve({ reused: req.reusedSocket, seats: j && j.seatbid ? j.seatbid.length : 0 });
      });
    });
    req.on('error', reject); req.end(body);
  });
}
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  — ' + detail : '')); };
(async () => {
  await require('./_probe_win_e2e_lib.js').waitUnblocked();     // 本机所有测试共用反作弊的每分钟额度，先等它空出来
  const tag = Date.now().toString(36);
  const ids = [1, 2, 3].map((i) => 'ka-' + tag + '-' + i);
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  const rs = [];
  for (let i = 0; i < ids.length; i++) { rs.push(await post(agent, winBody(ids[i], 'ka' + i))); if (i < ids.length - 1) await new Promise((r) => setTimeout(r, 4000)); }
  agent.destroy();
  check('3 笔都经同一条连接发出（第 2、3 笔是复用连接）', rs[0].seats === 1 && rs[1].reused === true && rs[2].reused === true && rs[1].seats === 1 && rs[2].seats === 1, JSON.stringify(rs));
  await new Promise((r) => setTimeout(r, 2000));
  const conn = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const count = async (sql, id) => Number((await conn.query(sql, [id]))[0][0].n);
  for (const id of ids) {
    const bid = await count('SELECT COUNT(*) n FROM bid_bid_log WHERE req_id=?', id);
    const net = await count('SELECT COUNT(*) n FROM net_bid_request WHERE req_id=?', id);
    const win = await count('SELECT COUNT(*) n FROM bid_win_log WHERE req_id=?', id);
    check(`${id}：出价留痕 ${bid} 条、询价留痕 ${net} 条、胜出行 ${win} 条`, bid >= 1 && net >= 1 && win === 1);
  }
  await conn.end();
  console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e && e.message); process.exit(2); });
