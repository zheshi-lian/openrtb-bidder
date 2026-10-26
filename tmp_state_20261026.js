'use strict';
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2, charset: 'utf8mb4' });
  const show = async (label, sql, args) => { try { const [r] = await p.query(sql, args || []); console.log('\n=== ' + label + ' ===\n' + JSON.stringify(r, null, 1).slice(0, 2500)); } catch (e) { console.log('\n=== ' + label + ' === FAIL ' + e.message); } };
  await show('账号（按邮箱）', "SELECT id,username,type,scope,status,producing_mode,email_verified,balance_micros,customer_note FROM accounts WHERE username='growthloop.ops2026@gmail.com'");
  await show('余额（GrowthLoop Ops）', "SELECT * FROM adv_balance WHERE advertiser='GrowthLoop Ops'");
  await show('计划 50/70', "SELECT id,name,advertiser,app_category,target_cpm_micros,is_test,status,review_status,creative_id,landing_url,daily_budget_micros,total_budget_micros FROM adv_campaign WHERE id IN (50,70)");
  await show('计划 70 定向', "SELECT * FROM adv_campaign_target WHERE campaign_id=70 LIMIT 5");
  await show('adv_ledger 结构', "SHOW COLUMNS FROM adv_ledger");
  await show('daily_spend 结构', "SHOW COLUMNS FROM daily_spend");
  await show('recharge 表', "SHOW TABLES LIKE '%recharge%'");
  await show('password_reset 结构', "SHOW COLUMNS FROM password_reset");
  await show('最近重置行', "SELECT id,username,acct_type,expires,used,created_at FROM password_reset ORDER BY id DESC LIMIT 3");
  await p.end();
})().catch(e => { console.error(e); process.exit(1); });
