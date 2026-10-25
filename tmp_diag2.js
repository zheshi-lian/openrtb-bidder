'use strict';
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
const show = (t, r) => { console.log('\n===== ' + t + ' ====='); const l = rows(r); console.log(l.length ? JSON.stringify(l, null, 1) : '(空)'); };
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  show('ad_units(dellai.xyz)', await p.query(`SELECT ad_unit_id,name,format,floor_cny,status,app_id,review_status,visible FROM ad_units WHERE publisher='dellai.xyz' ORDER BY id ASC LIMIT 40`));
  show('campaigns(advertiser=星座)', await p.query(`SELECT id,name,advertiser,status,review_status,is_test,app_category,country,bid_value,target_cpm_micros,budget_micros,creative_id,daily_budget_micros,start_date,end_date FROM adv_campaign WHERE advertiser='星座' OR name LIKE '%星座%' OR name LIKE '%Astro%' OR name LIKE '%astro%' ORDER BY id DESC LIMIT 20`));
  show('adv_balance(星座)', await p.query(`SELECT * FROM adv_balance WHERE advertiser LIKE '%星座%' LIMIT 10`));
  show('adv_recharge(星座)', await p.query(`SELECT id,advertiser,amount_micros,note,created_at FROM adv_recharge WHERE advertiser LIKE '%星座%' ORDER BY id DESC LIMIT 10`));
  show('publisher(dellai.xyz)', await p.query(`SELECT domain,name,cat,geo,keywords,review_status,api_key,payout_rate,status FROM publishers WHERE domain='dellai.xyz'`));
  show('在投计划全量 status=1', await p.query(`SELECT id,name,advertiser,app_category,bid_value,target_cpm_micros,status,review_status,is_test,creative_id FROM adv_campaign WHERE status=1 ORDER BY id DESC LIMIT 40`));
  show('bid_win_log 近10', await p.query(`SELECT id,imp_id,campaign_id,publisher,ad_unit_id,price_micros,billable,is_test,created_at FROM bid_win_log ORDER BY id DESC LIMIT 10`));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
