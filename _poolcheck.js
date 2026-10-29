const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (s) => { const [r] = await pool.query(s).catch(e=>[{err:e.message}]); return r; };
  console.log(JSON.stringify(await q("SHOW GLOBAL STATUS LIKE 'Threads_connected'")));
  console.log(JSON.stringify(await q("SHOW GLOBAL STATUS LIKE 'Threads_running'")));
  const pl = await q("SELECT id, user, db, command, time, state, LEFT(info,80) info FROM information_schema.processlist WHERE db='zhuque' ORDER BY time DESC LIMIT 12");
  for (const r of pl) console.log(r.id, r.command, 'time='+r.time, r.state, (r.info||'').slice(0,60));
  await pool.end();
})();
