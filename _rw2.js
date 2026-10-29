const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  console.log('rw_token cols:', (await q("SHOW COLUMNS FROM rw_token")).map(c=>c.Field).join(','));
  console.log('rw_token recent:', JSON.stringify(await q("SELECT * FROM rw_token ORDER BY id DESC LIMIT 3")));
  await pool.end();
})();
