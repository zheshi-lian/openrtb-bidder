const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  console.log('app_event total:', JSON.stringify(await q("SELECT COUNT(*) n, MIN(day) mn, MAX(day) mx FROM app_event")));
  console.log('by event all-time:', JSON.stringify(await q("SELECT event, COUNT(*) n FROM app_event GROUP BY event ORDER BY n DESC LIMIT 12")));
  console.log('by app:', JSON.stringify(await q("SELECT app, COUNT(*) n FROM app_event GROUP BY app ORDER BY n DESC LIMIT 12")));
  await pool.end();
})();
