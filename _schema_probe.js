const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const out = {};
  out.tables = (await q("SHOW TABLES")).map(r=>Object.values(r)[0]).filter(t=>/imp|creative|unit|ledger|win|analytics|event|session/.test(t));
  out.units_cols = await q("SHOW COLUMNS FROM ad_units");
  out.units44 = await q("SELECT id, name, format, status, owner_account FROM ad_units WHERE name LIKE 'au_mvn%' OR name LIKE 'au_mvp%' OR owner_account='44' LIMIT 30").catch(e=>({err:e.message}));
  // fallback: find units of publisher 44 by whatever column
  out.camp118_materials = await q("SELECT id, campaign_id, format, LEFT(content,40) c FROM campaign_creatives WHERE campaign_id BETWEEN 118 AND 121").catch(async()=>await q("SELECT 1").then(()=>({err:'no campaign_creatives'})));
  console.log(JSON.stringify(out, null, 1));
  await pool.end();
})();
