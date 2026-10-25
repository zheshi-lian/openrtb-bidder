// 收尾体检：① 已登记主体的代客入账（正向）② 新增/改动页面可达与要素齐全
const fs = require('fs'); const path = require('path');
try { const txt = fs.readFileSync(path.join(__dirname, '.env'), 'utf8'); txt.split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2]; }); } catch (e) {}
const mysql = require('mysql2/promise');
const security = require('./security');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const db = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const adm = rows(await db.query(`SELECT id,username,type FROM accounts WHERE type='admin' ORDER BY id LIMIT 1`))[0];
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + security.issueToken(adm) };
  const advs = (await (await fetch('http://127.0.0.1:8080/api/accounts', { headers: H })).json()).filter(a => a.type === 'advertiser');
  const real = advs.find(a => a.scope === 'demobrand') || advs[0];
  const before = rows(await db.query(`SELECT balance_micros FROM adv_balance WHERE advertiser=?`, [real.scope]))[0];
  const r = await (await fetch('http://127.0.0.1:8080/api/advertiser/recharge', { method: 'POST', headers: H, body: JSON.stringify({ advertiser: real.scope, amount_cny: 0.5, payment_ref: 'FINAL-CHECK-2026', note: '收尾体检' }) })).json();
  const after = rows(await db.query(`SELECT balance_micros FROM adv_balance WHERE advertiser=?`, [real.scope]))[0];
  console.log('① 已登记主体入账:', r.ok ? ('OK +¥0.5 → ¥' + (after.balance_micros / 1e6).toFixed(4)) : ('FAIL ' + JSON.stringify(r)));

  // ② 页面可达性（本地）
  for (const p of ['/admin-recharge.html', '/adv-account.html', '/campaigns.html', '/ops_console.html']) {
    const resp = await fetch('http://127.0.0.1:8080' + p);
    const html = await resp.text();
    const has = (s) => html.indexOf(s) >= 0;
    console.log('② ' + p.padEnd(24) + ' HTTP ' + resp.status + '  字节=' + html.length
      + (p === '/admin-recharge.html' ? ('  [下拉=' + has('dc_adv') + ' 代客入账=' + has('directCredit') + ' 申请单审批=' + has('loadRequests') + ' 扫码核验=' + has('loadQrOrders') + ' 收款码=' + has('uploadQr') + ']') : '')
      + (p === '/adv-account.html' ? ('  [线下申请=' + has('submitRechargeRequest') + ' 扫码=' + has('createQrOrder') + ' 我的申请=' + has('loadRechargeRequests') + ']') : '')
      + (p === '/campaigns.html' ? ('  [品类默认all=' + /<option value="all" selected>/.test(html) + ' 定向收窄提示=' + has('_nar') + ']') : '')
      + (p === '/ops_console.html' ? ('  [迁移提示=' + has('/admin-recharge.html') + ']') : ''));
  }
  await db.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
