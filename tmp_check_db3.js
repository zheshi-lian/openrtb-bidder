const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  console.log(JSON.stringify(await q("SELECT id,name,advertiser,review_status,is_test,status,os,device_type,promotion_type,platform,app_category,geo_country,budget_micros FROM adv_campaign WHERE id IN (7,19,50,18,70)"), null, 1));
  console.log('--- publishers ---');
  console.log(JSON.stringify(await q("SELECT domain,name,payout_rate,review_status FROM publishers WHERE domain LIKE '%free%' OR domain LIKE '%dellai%'"), null, 1));
  await pool.end();
})();
