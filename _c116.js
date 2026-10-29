const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  const rows = await q("SELECT id, name, status, budget_micros, target_cpm_micros, DATE(created_at) d, target_units FROM adv_campaign WHERE id IN (116,117)");
  for (const r of (rows||[])) console.log(r.id, r.name.slice(0,30), 'st='+r.status, 'budget='+(r.budget_micros/1e8)+'k', 'cpm='+(r.target_cpm_micros/1e6), 'created='+r.d, 'tu='+r.target_units.slice(0,40));
  console.log('creatives:', JSON.stringify(await q("SELECT campaign_id, COUNT(*) n FROM campaign_creative WHERE campaign_id IN (116,117) GROUP BY campaign_id")));
  await pool.end();
})();
