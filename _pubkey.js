const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  const cols = await q("SHOW COLUMNS FROM publishers");
  console.log('cols:', cols.map(c=>c.Field).join(','));
  const rows = await q("SELECT * FROM publishers LIMIT 5");
  for (const r of rows) console.log(JSON.stringify(r).slice(0,300));
  await pool.end();
})();
