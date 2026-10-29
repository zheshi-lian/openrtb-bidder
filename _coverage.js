const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const camps = await q("SELECT id, name, status, target_units FROM adv_campaign WHERE status=1");
  const units = await q("SELECT ad_unit_id, name, format FROM ad_units WHERE publisher='dellai.xyz' AND status=1");
  const covered = new Set();
  for (const c of camps) (c.target_units||'').split(',').filter(Boolean).forEach(u=>covered.add(u.trim()));
  const un = units.filter(u=>!covered.has(u.ad_unit_id));
  console.log('live campaigns:', camps.map(c=>c.id).join(','));
  console.log('units total:', units.length, 'covered:', units.length-un.length, 'UNCOVERED:', un.length);
  for (const u of un) console.log('  UNCOVERED', u.ad_unit_id, u.format, u.name);
  // 90天真实胜出按单元
  const wins = await q("SELECT unit_id, COUNT(*) n, SUM(price_micros) p FROM bid_win_log WHERE is_test=0 AND billable=1 AND created_at > DATE_SUB(NOW(), INTERVAL 90 DAY) GROUP BY unit_id ORDER BY n DESC");
  console.log('wins by unit (90d real):'); for (const w of wins) console.log(' ', w.unit_id, w.n, (w.p/1e6).toFixed(2)+'CNY');
  await pool.end();
})();
