const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  console.log("app_category='*' 的计划:", JSON.stringify(rows(await p.query(`SELECT id,name,advertiser,app_category,status FROM adv_campaign WHERE app_category='*'`)), null, 1));
  console.log('品类分布(在投):', JSON.stringify(rows(await p.query(`SELECT app_category,COUNT(*) AS n FROM adv_campaign WHERE status=1 GROUP BY app_category`)), null, 1));
  console.log('广告位底价分布:', JSON.stringify(rows(await p.query(`SELECT floor_cny,COUNT(*) AS n FROM ad_units GROUP BY floor_cny ORDER BY floor_cny DESC LIMIT 10`)), null, 1));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
