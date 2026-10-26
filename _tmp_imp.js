const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 4 });
  const [w] = await pool.query('SELECT id,imp_id,req_id,campaign_id,price_micros,billable,is_test,created_at FROM bid_win_log ORDER BY id DESC LIMIT 5');
  console.log('最近胜出行:'); w.forEach(r => console.log('  id=' + r.id, 'imp_id=' + JSON.stringify(r.imp_id), 'req_id=' + JSON.stringify(r.req_id), 'cid=' + r.campaign_id, 'price=' + r.price_micros, 'billable=' + r.billable));
  const [l] = await pool.query('SELECT id,imp_id,charge_micros,billable,insufficient FROM adv_ledger ORDER BY id DESC LIMIT 5');
  console.log('最近账本行:'); l.forEach(r => console.log('  id=' + r.id, 'imp_id=' + JSON.stringify(r.imp_id), 'charge=' + r.charge_micros, 'insufficient=' + r.insufficient));
  const [a] = await pool.query('SELECT imp_id,moment FROM bid_win_ai_feature ORDER BY id DESC LIMIT 5');
  console.log('最近 AI 特征:'); a.forEach(r => console.log('  imp_id=' + JSON.stringify(r.imp_id), 'moment=' + r.moment));
  const [m] = await pool.query("SELECT id,advertiser,router_token,secret FROM mmp_configs");
  console.log('mmp_configs:'); m.forEach(r => console.log('  id=' + r.id, r.advertiser, 'token=' + JSON.stringify((r.router_token || '').slice(0, 12)), 'secret=' + JSON.stringify(r.secret)));
  await pool.end();
})();
