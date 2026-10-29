const mysql = require('mysql2/promise');
const fs = require('fs');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  const w = await q("SELECT COUNT(*) n FROM bid_win_log WHERE publisher='free.dellai.xyz'");
  const u = await q("SELECT COUNT(*) n FROM ad_units WHERE publisher='free.dellai.xyz'");
  console.log('free.dellai.xyz wins:', w[0].n, 'units:', u[0].n);
  if (w[0].n == 0) {
    fs.writeFileSync('backups/mock_cleanup_20261028/pub_free.json', JSON.stringify(await q("SELECT * FROM publishers WHERE domain='free.dellai.xyz'")));
    await q("DELETE FROM ad_units WHERE publisher='free.dellai.xyz'");
    await q("DELETE FROM publishers WHERE domain='free.dellai.xyz'");
    console.log('deleted');
  }
  await pool.end();
})();
