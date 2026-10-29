const mysql = require('mysql2/promise');
const fs = require('fs');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  const bak = {
    publishers: await q("SELECT * FROM publishers WHERE domain IN ('astro-qa-demo.com','iso-test-23269.com')"),
    units: await q("SELECT * FROM ad_units WHERE publisher IN ('astro-qa-demo.com','iso-test-23269.com')"),
  };
  fs.writeFileSync('backups/mock_cleanup_20261028/test_publishers.json', JSON.stringify(bak,null,1));
  await q("DELETE FROM ad_units WHERE publisher IN ('astro-qa-demo.com','iso-test-23269.com')");
  const r = await q("DELETE FROM publishers WHERE domain IN ('astro-qa-demo.com','iso-test-23269.com')");
  console.log('deleted publishers:', r.affectedRows);
  const left = await q("SELECT domain, status FROM publishers");
  console.log('remaining publishers:', left.map(x=>x.domain+'(st'+x.status+')').join(', '));
  await pool.end();
})();
