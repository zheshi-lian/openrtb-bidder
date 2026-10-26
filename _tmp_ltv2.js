const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  try {
    const [c] = await pool.query('SHOW COLUMNS FROM user_revenue_event');
    console.log('列：', c.map(x => x.Field).join(','));
  } catch (e) { console.log('表不存在：', e.message.slice(0, 80)); await pool.end(); return; }
  const [n] = await pool.query('SELECT COUNT(*) n FROM user_revenue_event');
  console.log('总行数：', n[0].n);
  const [r] = await pool.query('SELECT * FROM user_revenue_event ORDER BY id DESC LIMIT 5').catch(() => [[]]);
  console.log('最近行：'); r.forEach(x => console.log('  ', JSON.stringify(x).slice(0, 220)));
  await pool.end();
})();
