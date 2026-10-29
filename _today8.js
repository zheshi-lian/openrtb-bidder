const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  const rows = await q(`SELECT imp_id, ad_format, ad_unit_id, product_key, campaign_id, publisher, device_model, os, created_at, LEFT(req_id,20) req
    FROM bid_win_log WHERE is_test=0 AND ad_unit_id='' AND created_at > DATE_SUB(NOW(), INTERVAL 36 HOUR) ORDER BY created_at DESC LIMIT 10`);
  for (const r of rows) { const d = r.created_at ? new Date(r.created_at).toISOString().slice(5,16) : '-'; console.log(d, r.ad_format, 'camp='+r.campaign_id, r.publisher, r.os, r.req); }
  await pool.end();
})();
