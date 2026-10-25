const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  console.log(JSON.stringify(await q("SELECT id,username,type,scope,account_code,status,LEFT(pass_hash,12) ph,invite_status,email_verified,producing_mode FROM accounts WHERE username LIKE 'growthloop%' OR username LIKE 'publishloop%'"), null, 1));
  console.log(JSON.stringify(await q("SELECT id,advertiser,balance_micros FROM adv_balance WHERE advertiser LIKE 'Growth%'"), null, 1));
  console.log(JSON.stringify(await q("SHOW COLUMNS FROM accounts"), null, 1));
  await pool.end();
})();
