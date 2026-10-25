const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  console.log('billing_account(publisher):', JSON.stringify(rows(await p.query(`SELECT party_type,party,balance_micros FROM billing_account WHERE party_type='publisher' ORDER BY balance_micros DESC LIMIT 10`)), null, 1));
  console.log('billing_txn(dellai.xyz):', JSON.stringify(rows(await p.query(`SELECT party,kind,COUNT(*) AS n,SUM(amount_micros) AS s FROM billing_txn WHERE party='dellai.xyz' GROUP BY party,kind`)), null, 1));
  console.log('billing_txn 最近5条:', JSON.stringify(rows(await p.query(`SELECT party_type,party,kind,amount_micros,ref FROM billing_txn ORDER BY id DESC LIMIT 5`)), null, 1));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
