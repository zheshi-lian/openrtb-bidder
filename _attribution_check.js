const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  // 按天切：空 ad_unit_id / 空 product_key 是修复前积压还是修复后仍在新增
  out = {};
  out.empty_unit_by_day = await q(`SELECT DATE(created_at) d, COUNT(*) n FROM bid_win_log WHERE is_test=0 AND ad_unit_id='' GROUP BY DATE(created_at) ORDER BY d`);
  out.empty_pk_by_day = await q(`SELECT DATE(created_at) d, COUNT(*) n, SUM(ad_unit_id<>'') has_unit FROM bid_win_log WHERE is_test=0 AND (product_key='' OR product_key IS NULL) GROUP BY DATE(created_at) ORDER BY d DESC LIMIT 8`);
  out.last48h = await q(`SELECT COUNT(*) n, SUM(ad_unit_id='') empty_unit, SUM(product_key='' OR product_key IS NULL) empty_pk FROM bid_win_log WHERE is_test=0 AND created_at > DATE_SUB(NOW(), INTERVAL 24 HOUR)`);
  await pool.end();
  console.log(JSON.stringify(out,null,1));
})();
