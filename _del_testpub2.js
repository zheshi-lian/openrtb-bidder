const mysql = require('mysql2/promise');
const fs = require('fs');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  const bak = {
    publishers: await q("SELECT * FROM publishers WHERE domain IN ('realops-demo.com','stargrow-lab.com')"),
    units: await q("SELECT * FROM ad_units WHERE publisher IN ('realops-demo.com','stargrow-lab.com')"),
  };
  fs.writeFileSync('backups/mock_cleanup_20261028/test_publishers_2.json', JSON.stringify(bak,null,1));
  await q("DELETE FROM ad_units WHERE publisher IN ('realops-demo.com','stargrow-lab.com')");
  const r = await q("DELETE FROM publishers WHERE domain IN ('realops-demo.com','stargrow-lab.com')");
  console.log('deleted:', r.affectedRows);
  const left = await q("SELECT domain, status FROM publishers");
  console.log('remaining:', left.map(x=>x.domain+'(st'+x.status+')').join(', '));
  await pool.end();
})();
