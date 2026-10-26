'use strict';
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2, charset: 'utf8mb4' });
  const [r] = await p.query("SELECT a.username,a.scope,a.producing_mode,a.status,b.balance_micros FROM accounts a LEFT JOIN adv_balance b ON b.advertiser=a.scope WHERE a.type='advertiser' ORDER BY a.id");
  console.log('ACCOUNTS\n' + JSON.stringify(r, null, 1));
  const [s] = await p.query("SELECT k,v FROM system_config WHERE k='platform_mode'");
  console.log('PLATFORM', JSON.stringify(s));
  const [c] = await p.query("SELECT id,name,advertiser,app_category,os,device_type,target_units,budget_micros,daily_cap_micros,status,is_test,review_status,creative_id,landing_url,bid_floor_micros FROM adv_campaign WHERE id IN (50,63,66,70)");
  console.log('CAMPAIGNS\n' + JSON.stringify(c, null, 1));
  const [cr] = await p.query("SELECT id,campaign_id,advertiser,format,type,title,creative_status,landing_url FROM creatives WHERE id=113 OR campaign_id=70");
  console.log('CREATIVE\n' + JSON.stringify(cr, null, 1));
  await p.end();
})().catch(e => { console.error(e); process.exit(1); });
