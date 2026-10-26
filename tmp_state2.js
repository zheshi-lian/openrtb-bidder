'use strict';
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2, charset: 'utf8mb4' });
  const show = async (label, sql, args) => { try { const [r] = await p.query(sql, args || []); console.log('\n=== ' + label + ' ===\n' + JSON.stringify(r, null, 1).slice(0, 3000)); } catch (e) { console.log('\n=== ' + label + ' === FAIL ' + e.message); } };
  await show('accounts 列', "SHOW COLUMNS FROM accounts");
  await show('adv_campaign 列', "SHOW COLUMNS FROM adv_campaign");
  await show('账号', "SELECT id,username,type,scope,status,producing_mode,email_verified,customer_note FROM accounts WHERE username='growthloop.ops2026@gmail.com'");
  await show('计划 50/61/70', "SELECT id,name,advertiser,app_category,target_cpm_micros,is_test,status,review_status,creative_id FROM adv_campaign WHERE id IN (50,61,70)");
  await show('在投计划', "SELECT id,name,advertiser,app_category,target_cpm_micros,is_test,status,review_status FROM adv_campaign WHERE status=1 ORDER BY id");
  await show('定向表', "SHOW TABLES LIKE '%target%'");
  await show('password_reset 行', "SELECT token,username,acct_type,expires,used,created_at FROM password_reset ORDER BY created_at DESC LIMIT 3");
  await p.end();
})().catch(e => { console.error(e); process.exit(1); });
