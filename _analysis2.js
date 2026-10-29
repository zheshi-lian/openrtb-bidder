const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  const out = {};
  out.empty_unit_wins = await q(`SELECT product_key, COUNT(*) n, MIN(created_at) mn, MAX(created_at) mx FROM bid_win_log WHERE ad_unit_id='' AND is_test=0 GROUP BY product_key`);
  out.legacy_units = await q(`SELECT ad_unit_id u, product_key, COUNT(*) n, MAX(created_at) mx FROM bid_win_log WHERE ad_unit_id IN ('au_mvjk110c7smtxp','au_mvl42s24n8j4rh') GROUP BY ad_unit_id, product_key`);
  out.pk_dist = await q(`SELECT product_key, COUNT(*) n FROM bid_win_log WHERE is_test=0 AND created_at>DATE_SUB(NOW(),INTERVAL 30 DAY) GROUP BY product_key ORDER BY n DESC`);
  out.funnel = await q(`SELECT event_name, COUNT(*) n FROM app_event WHERE created_at>DATE_SUB(NOW(),INTERVAL 14 DAY) GROUP BY event_name ORDER BY n DESC LIMIT 15`);
  out.daily14 = await q(`SELECT DATE(created_at) d, COUNT(*) wins, ROUND(SUM(price_micros)/1e6,3) cny FROM bid_win_log WHERE is_test=0 AND created_at>DATE_SUB(NOW(),INTERVAL 14 DAY) GROUP BY DATE(created_at) ORDER BY d DESC`);
  out.leads = await q("SELECT status, COUNT(*) n FROM growth_leads GROUP BY status");
  await pool.end();
  console.log(JSON.stringify(out,null,1));
})();
