const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const [r] = await pool.query("SELECT id,type,scope,account_class,producing_mode FROM accounts WHERE type='advertiser' ORDER BY id DESC");
  console.log('广告主账户:'); r.forEach(a => console.log('  #' + a.id, a.scope, '| class=' + (a.account_class || '-'), '| producing=' + a.producing_mode));
  const [p] = await pool.query("SELECT id,scope,account_class FROM accounts WHERE type='publisher' ORDER BY id DESC LIMIT 10");
  console.log('媒体账户:'); p.forEach(a => console.log('  #' + a.id, a.scope, '| class=' + (a.account_class || '-')));
  const [c] = await pool.query("SELECT advertiser, COUNT(*) n, SUM(status=1) live, SUM(is_test=0) real_n FROM adv_campaign GROUP BY advertiser ORDER BY n DESC");
  console.log('计划归属:'); c.forEach(x => console.log('  ' + x.advertiser, '共' + x.n, '在投' + x.live, '非测试' + x.real_n));
  await pool.end();
})();
