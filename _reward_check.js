const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  console.log('credit_ledger recent:', JSON.stringify(await q("SELECT * FROM credit_ledger ORDER BY id DESC LIMIT 3")).slice(0,400));
  console.log('user_revenue recent:', JSON.stringify(await q("SELECT * FROM user_revenue_event ORDER BY id DESC LIMIT 3")).slice(0,400));
  console.log('reward wins billed:', JSON.stringify(await q("SELECT COUNT(*) n FROM bid_win_log w WHERE w.billable=1 AND w.ad_format='rewarded'")));
  await pool.end();
})();
