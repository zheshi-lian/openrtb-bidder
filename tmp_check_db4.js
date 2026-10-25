const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  console.log('--- ad_units cols ---');
  console.log(JSON.stringify((await q("SHOW COLUMNS FROM ad_units")).map(c => c.Field)));
  console.log('--- ad_units ---');
  console.log(JSON.stringify(await q("SELECT id,ad_unit_id,publisher,name,format,app_id,status,review_status,floor_cny FROM ad_units WHERE publisher='free.dellai.xyz'"), null, 1));
  console.log('--- apps ---');
  console.log(JSON.stringify(await q("SELECT id,name,bundle,platform FROM apps WHERE publisher='free.dellai.xyz' OR bundle LIKE '%free.dellai%'"), null, 1));
  console.log('--- recharge requests ---');
  console.log(JSON.stringify(await q("SELECT * FROM recharge_request ORDER BY id DESC LIMIT 5"), null, 1));
  await pool.end();
})();
