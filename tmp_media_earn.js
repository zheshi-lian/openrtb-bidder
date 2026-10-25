// 媒体侧收益是否入账（dellai.xyz）
const mysql = require('mysql2/promise');
const rows = r => (Array.isArray(r) ? r[0] : r) || [];
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const t = rows(await p.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='zhuque' AND (table_name LIKE '%ledger%' OR table_name LIKE '%earn%' OR table_name LIKE '%settle%' OR table_name LIKE '%payout%' OR table_name LIKE '%revenue%')`));
  console.log('相关表:', t.map(x => x.table_name || x.TABLE_NAME).join(', '));
  for (const name of t.map(x => x.table_name || x.TABLE_NAME)) {
    try {
      const cols = rows(await p.query(`SHOW COLUMNS FROM \`${name}\``)).map(c => c.Field);
      const pubCol = cols.find(c => /publisher|domain|pub/i.test(c));
      if (!pubCol) { console.log(`\n${name}: 无 publisher 列 (${cols.slice(0, 8).join(',')})`); continue; }
      const amt = cols.find(c => /amount|micros|price|money|fee/i.test(c));
      const r = rows(await p.query(`SELECT ${pubCol} pub, COUNT(*) n${amt ? `, SUM(${amt}) s` : ''} FROM \`${name}\` WHERE ${pubCol}='dellai.xyz' GROUP BY ${pubCol}`));
      console.log(`\n${name} (dellai.xyz):`, JSON.stringify(r));
    } catch (e) { console.log(`\n${name}: ERR ${e.message.slice(0, 60)}`); }
  }
  await p.end();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
