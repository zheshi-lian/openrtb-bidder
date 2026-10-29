// 清库（业务数据清零）：投放/创意/单元/遥测/学习/奖励/落地页检查。保留：账号、发布方、余额、资金流水、充值、平台配置。
const fs = require('fs');
for (const line of fs.readFileSync('.env','utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g,'');
}
const mysql = require('mysql2/promise');
const WIPE = [
  'adv_campaign','campaign_creative','campaign_delivery','campaign_retarget_pool','creatives',
  'creative_learning','creative_loop_run','creative_task','creative_i18n','daily_spend',
  'auction_claim','bid_bid_log','bid_clearing_price','bid_req_log','bid_win_log','bid_win_ai_feature',
  'conv_log','net_bid_request','win_notice','intent_audit','audience_signal','review_audit_log',
  'ad_units','app_event','apps','sdk_event','sdk_device','attrib_app','attrib_event','identity_app_seen',
  'omid_event','vast_event','user_revenue_event','ml_feature_log','ml_calibration','ml_feature_ref',
  'reward_log','rw_token','credit_ledger','app_credits','t2v_credit','t2v_job','t2v_reward',
  'landing_check','landing_view','insight_apply_log','agent_action_log','alerts','notification',
];
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', user: process.env.BACKUP_DB_USER, password: process.env.BACKUP_DB_PASS, database: 'zhuque', connectionLimit: 3, multipleStatements: true });
  const done = [], fail = [];
  for (const t of WIPE) {
    try { await pool.query('TRUNCATE TABLE `' + t + '`'); done.push(t); }
    catch (e) { fail.push(t + ': ' + e.message.slice(0, 60)); }
  }
  console.log('cleared:', done.length);
  if (fail.length) console.log('failed:', fail.join(' | '));
  // 复核保留项
  const [[acc]] = await pool.query('SELECT COUNT(*) n FROM accounts');
  const [[pub]] = await pool.query('SELECT COUNT(*) n FROM publishers');
  const [[bal]] = await pool.query('SELECT COUNT(*) n, SUM(balance_micros)/1e6 total_cny FROM adv_balance');
  console.log('kept: accounts=' + acc.n + ' publishers=' + pub.n + ' adv_balance=' + bal.n + ' (¥' + bal.total_cny + ')');
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
