const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const out = {};
  out.camps_all = await q("SELECT id, name, advertiser, status, is_test, budget_micros, target_units<>'' has_tu FROM adv_campaign WHERE id>=100 ORDER BY id");
  out.win_cols = (await q("SHOW COLUMNS FROM bid_win_log")).map(c=>c.Field);
  await pool.end();
  console.log(JSON.stringify(out,null,1));
})();
