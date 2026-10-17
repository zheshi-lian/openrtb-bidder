'use strict';
const mysql = require('mysql2/promise');
const Q = [
  ["accounts", "SELECT type,scope,account_class,producing_mode FROM accounts WHERE account_class IN ('A_internal','B_external') ORDER BY scope,type"],
  ["adv_balance", "SELECT advertiser,balance_micros FROM adv_balance WHERE balance_micros>0 ORDER BY balance_micros DESC LIMIT 12"],
  ["adv_campaign", "SELECT id,advertiser,name,app_category,status,review_status,is_test,bid_value,creative_id,budget_micros FROM adv_campaign WHERE status=1 ORDER BY id DESC LIMIT 12"],
  ["creatives", "SELECT advertiser,format,title,creative_status,impressions,clicks,spend_micros FROM creatives ORDER BY id DESC LIMIT 12"],
  ["publishers", "SELECT domain,name,payout_rate,api_key FROM publishers ORDER BY id DESC LIMIT 8"],
  ["ad_units", "SELECT ad_unit_id,publisher,name,format,floor_cny,status FROM ad_units ORDER BY id DESC LIMIT 16"],
  ["bid_win_log", "SELECT COUNT(*) n, COALESCE(SUM(price_micros),0) s FROM bid_win_log WHERE billable=1 AND is_test=0"],
  ["adv_ledger", "SELECT COUNT(*) n, COALESCE(SUM(charge_micros),0) s FROM adv_ledger WHERE billable=1 AND insufficient=0"],
  ["bid_win_ai_feature", "SELECT COUNT(*) n, COUNT(DISTINCT moment) moments FROM bid_win_ai_feature"],
  ["conv_log", "SELECT COUNT(*) n, COALESCE(SUM(amount),0) s FROM conv_log WHERE type='conversion'"],
  ["app_credits", "SELECT COUNT(*) n, COALESCE(SUM(credits_micros),0) s FROM app_credits"],
  ["network_ledger", "SELECT type, COUNT(*) n, COALESCE(SUM(amount_micros),0) s FROM network_ledger GROUP BY type"],
  ["adv_recharge", "SELECT id,advertiser,amount_micros,note,created_at FROM adv_recharge ORDER BY id DESC LIMIT 6"],
];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  for (const [name, sql] of Q) {
    try { await p.query(sql); console.log('OK   ' + name); }
    catch (e) { console.log('FAIL ' + name + ' → ' + e.message); }
  }
  await p.end();
})();
