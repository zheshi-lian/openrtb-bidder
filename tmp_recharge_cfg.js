const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  console.log('recharge.qr.* 配置:', JSON.stringify(rows(await p.query(`SELECT k,v FROM system_config WHERE k LIKE 'recharge%'`)), null, 1));
  console.log('recharge_order 近10:', JSON.stringify(rows(await p.query(`SELECT order_no,advertiser,channel,amount_cny,status,created_at FROM recharge_order ORDER BY id DESC LIMIT 10`)), null, 1));
  const t = rows(await p.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='zhuque' AND table_name LIKE '%recharge%'`));
  console.log('recharge 相关表:', t.map(x => x.table_name || x.TABLE_NAME).join(','));
  console.log('adv_recharge 近5:', JSON.stringify(rows(await p.query(`SELECT id,advertiser,amount_micros,note,created_at FROM adv_recharge ORDER BY id DESC LIMIT 5`)), null, 1));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
