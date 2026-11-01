// 2026-11-01 运营快照：在投计划/近24h成交/流量分类/双边余额
const fs = require('fs');
const path = require('path');
// 与 server.js 同款 .env 解析
const envTxt = fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8');
const env = {};
envTxt.split(/\r?\n/).forEach(l => {
  const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');

(async () => {
  const conn = await mysql.createConnection({
    host: '127.0.0.1', user: env.BACKUP_DB_USER || 'test',
    password: env.BACKUP_DB_PASS || '', database: 'zhuque', charset: 'utf8mb4'
  });

  const q = async (sql, params) => (await conn.execute(sql, params))[0];

  console.log('=== 在投/暂停计划（is_test=0） ===');
  const camps = await q(`SELECT id, name, status, is_test, bid_value, goal_type, budget, submitted_at, reviewed_at FROM adv_campaign WHERE is_test=0 ORDER BY id`);
  camps.forEach(c => console.log(`#${c.id} ${c.name} status=${c.status} bid=¥${c.bid_value} goal=${c.goal_type||'-'} daily=${c.budget||'-'} sub=${c.submitted_at ? 'y' : 'n'} rev=${c.reviewed_at ? 'y' : 'n'}`));

  console.log('\n=== 近24h bid_win_log 生产成交（is_test=0&billable=1） ===');
  const win24 = await q(`SELECT traffic_class, COUNT(*) n, ROUND(SUM(price_micros)/1e6,2) cny FROM bid_win_log WHERE created_at > NOW()-INTERVAL 24 HOUR AND is_test=0 AND billable=1 GROUP BY traffic_class`);
  if (!win24.length) console.log('(无)');
  win24.forEach(r => console.log(`${r.traffic_class}: ${r.n} 笔 ¥${r.cny}`));

  console.log('\n=== 近24h 按产品/单元 ===');
  const byUnit = await q(`SELECT w.ad_unit_id, u.name unit_name, COUNT(*) n, ROUND(SUM(w.price_micros)/1e6,2) cny
    FROM bid_win_log w LEFT JOIN ad_units u ON u.id=w.ad_unit_id
    WHERE w.created_at > NOW()-INTERVAL 24 HOUR AND w.is_test=0 AND w.billable=1
    GROUP BY w.ad_unit_id, u.name ORDER BY n DESC LIMIT 20`);
  if (!byUnit.length) console.log('(无)');
  byUnit.forEach(r => console.log(`${r.ad_unit_id} ${r.unit_name || '?'}: ${r.n} 笔 ¥${r.cny}`));

  console.log('\n=== 双边余额 ===');
  const bal = await q(`SELECT account_id, balance_cny FROM adv_balance`);
  bal.forEach(b => console.log(`adv account ${b.account_id}: ¥${b.balance_cny}`));
  const bal2 = await q(`SHOW TABLES LIKE 'pub_balance'`).then(r => r.length ? q(`SELECT * FROM pub_balance`) : []);
  bal2.forEach(b => console.log('pub_balance:', JSON.stringify(b)));

  console.log('\n=== 两账户身份 ===');
  const accs = await q(`SELECT id, email, type, scope FROM accounts WHERE email IN ('lihuan_3920@163.com','14363238@qq.com')`);
  accs.forEach(a => console.log(JSON.stringify(a)));

  console.log('\n=== 平台近7天日成交趋势（生产口径） ===');
  const trend = await q(`SELECT DATE(created_at) d, COUNT(*) n, ROUND(SUM(price_micros)/1e6,2) cny FROM bid_win_log WHERE created_at > NOW()-INTERVAL 7 DAY AND is_test=0 AND billable=1 AND traffic_class='human' GROUP BY DATE(created_at) ORDER BY d`);
  if (!trend.length) console.log('(human 口径无成交)');
  trend.forEach(r => console.log(`${r.d}: ${r.n} 笔 ¥${r.cny}`));

  await conn.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
