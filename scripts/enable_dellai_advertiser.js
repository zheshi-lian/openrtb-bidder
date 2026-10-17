'use strict';
/* 把 dellai.xyz 的广告主账号纳入 A 类并开生产授权（它本来就是平台自有媒体，
 * 之前只标了 publisher 侧，导致它作为广告主参拍时 producing=0 → 零金额记账，
 * 演示里表现为"广告照投但广告主不扣费"）。 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [a] = await p.query("SELECT id,type,username,scope,account_class,producing_mode FROM accounts WHERE scope='dellai.xyz'");
  console.log('改前:'); console.table(a);
  await p.query("UPDATE accounts SET producing_mode=1, account_class='A_internal', customer_note='平台自有媒体 dellai.xyz（广告主侧）' WHERE scope='dellai.xyz' AND type='advertiser'");
  const [b] = await p.query("SELECT id,type,username,scope,account_class,producing_mode FROM accounts WHERE scope='dellai.xyz'");
  console.log('改后:'); console.table(b);
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
