const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  const cols = await q("SHOW COLUMNS FROM app_event");
  console.log('app_event cols:', cols.map(c=>c.Field).join(','));
  const ev = await q("SELECT event, COUNT(*) n FROM app_event WHERE created_at>DATE_SUB(NOW(),INTERVAL 14 DAY) GROUP BY event ORDER BY n DESC LIMIT 15").catch(async e=>{
    return await q("SELECT * FROM app_event ORDER BY id DESC LIMIT 3");
  });
  console.log('events:', JSON.stringify(ev).slice(0,600));
  await pool.end();
})();
