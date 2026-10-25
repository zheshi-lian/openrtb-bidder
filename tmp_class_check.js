const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  console.log('按分类汇总:', JSON.stringify(rows(await p.query(`SELECT account_class,type,COUNT(*) AS n,SUM(producing_mode) AS prod FROM accounts GROUP BY account_class,type`)), null, 1));
  console.log('A/B 类账号:', JSON.stringify(rows(await p.query(`SELECT id,username,type,scope,account_class,producing_mode FROM accounts WHERE account_class IN ('A_internal','B_external') ORDER BY account_class,scope`)), null, 1));
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
