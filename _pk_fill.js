const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  console.log('units pk bound:', JSON.stringify(await q("SELECT COUNT(*) total, SUM(product_key<>'') bound FROM ad_units WHERE publisher='dellai.xyz' AND status=1")));
  console.log('today empty-pk WITH unit, by unit:', JSON.stringify(await q("SELECT ad_unit_id u, COUNT(*) n FROM bid_win_log WHERE is_test=0 AND created_at>DATE_SUB(NOW(),INTERVAL 24 HOUR) AND (product_key='' OR product_key IS NULL) AND ad_unit_id<>'' GROUP BY ad_unit_id ORDER BY n DESC LIMIT 8")));
  await pool.end();
})();
