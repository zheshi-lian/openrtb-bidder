const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const [u] = await pool.query("SELECT ad_unit_id, publisher, format, status FROM ad_units WHERE format IN ('rewarded','ai_reward','ai_task') ORDER BY id DESC LIMIT 15");
  console.log('激励类广告位:'); u.forEach(x => console.log('  ', x.publisher, x.ad_unit_id, x.format, 'status=' + x.status));
  const [p] = await pool.query('SELECT domain, api_key FROM publishers ORDER BY id DESC LIMIT 12');
  console.log('媒体 api_key:'); p.forEach(x => console.log('  ', x.domain, String(x.api_key || '').slice(0, 24) + '…'));
  const [c] = await pool.query("SELECT id,advertiser,app_category,status,is_test,review_status FROM adv_campaign WHERE status=1 AND is_test=0 ORDER BY id DESC LIMIT 10");
  console.log('在投非测试计划:'); c.forEach(x => console.log('  #' + x.id, x.advertiser, x.app_category, 'review=' + x.review_status));
  await pool.end();
})();
