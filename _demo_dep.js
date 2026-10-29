const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { const [r] = await pool.query(sql, p || []); return r; };
  const wins = await q("SELECT COUNT(*) n FROM bid_win_log WHERE ad_unit_id LIKE 'au_demo%'");
  const plans = await q("SELECT id, name FROM adv_campaign WHERE target_units LIKE '%au_demo%' AND status=1");
  console.log('demo unit wins:', wins[0].n, '| live plans referencing demo units:', plans.length);
  await pool.end();
})();
