const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const [c] = await pool.query('SHOW COLUMNS FROM bid_win_ai_feature');
  console.log('列：', c.map(x => x.Field).join(','));
  const [n] = await pool.query('SELECT COUNT(*) n FROM bid_win_ai_feature');
  console.log('总行数：', n[0].n);
  try {
    const [r] = await pool.query('SELECT * FROM bid_win_ai_feature ORDER BY created_at DESC LIMIT 3');
    console.log('最近行：'); r.forEach(x => console.log('  ', JSON.stringify(x).slice(0, 260)));
  } catch (e) {
    const [r2] = await pool.query('SELECT * FROM bid_win_ai_feature LIMIT 3');
    console.log('任意行：'); r2.forEach(x => console.log('  ', JSON.stringify(x).slice(0, 260)));
  }
  // 本次回归的曝光
  const [w] = await pool.query('SELECT imp_id,req_id FROM bid_win_log ORDER BY id DESC LIMIT 3');
  console.log('最近胜出：'); w.forEach(x => console.log('  ', x.imp_id, x.req_id));
  await pool.end();
})();
