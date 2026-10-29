const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  try {
    const [rows] = await pool.query("SELECT * FROM adv_campaign WHERE id IN (116,117)");
    for (const r of rows) console.log(JSON.stringify({id:r.id, name:r.name&&r.name.slice(0,34), status:r.status, budget:r.budget_micros, cpm:r.target_cpm_micros, created:r.created_at, tu:(r.target_units||'').slice(0,50)}));
  } catch(e) { console.log('ERR', e.message); }
  await pool.end();
})();
