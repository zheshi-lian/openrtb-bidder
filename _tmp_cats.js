const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const [r] = await pool.query(`SELECT advertiser, app_category, COUNT(*) n, SUM(status=1) live, SUM(is_test=0) real_n
                                FROM adv_campaign GROUP BY advertiser, app_category ORDER BY n DESC`);
  console.log('计划（广告主 × 品类）:'); r.forEach(x => console.log('  ' + x.advertiser, '|', x.app_category, '| 共' + x.n, '在投' + x.live, '非测试' + x.real_n));
  const [b] = await pool.query('SELECT advertiser, balance_micros FROM adv_balance WHERE balance_micros>0');
  console.log('有余额的广告主:'); b.forEach(x => console.log('  ' + x.advertiser, '¥' + (x.balance_micros / 1e6).toFixed(2)));
  await pool.end();
})();
