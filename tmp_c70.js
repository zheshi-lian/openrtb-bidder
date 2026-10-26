'use strict';
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2, charset: 'utf8mb4' });
  const [c] = await p.query("SELECT * FROM adv_campaign WHERE id=70");
  const row = c[0] || {};
  const keep = ['id','name','advertiser','app_category','os','device_type','target_units','interest_target','exclude_audience','retarget','lookalike','budget_micros','daily_cap_micros','target_cpm_micros','bid_strategy','bid_value','status','is_test','review_status','creative_id','landing_url','promotion_type','platform','bid_floor_micros'];
  const out = {}; keep.forEach(k => out[k] = row[k]);
  out.has_html = String(row.creative_html || '').length;
  console.log(JSON.stringify(out, null, 1));
  const [cr] = await p.query("SELECT id,campaign_id,format,type,title,creative_status,LENGTH(IFNULL(content,'')) clen,LEFT(IFNULL(content,''),160) head FROM creatives WHERE campaign_id=70");
  console.log(JSON.stringify(cr, null, 1));
  const [cc] = await p.query("SELECT * FROM campaign_creative WHERE campaign_id=70");
  console.log('campaign_creative', JSON.stringify(cc));
  await p.end();
})().catch(e => { console.error(e); process.exit(1); });
