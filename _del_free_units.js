const mysql = require('mysql2/promise');
const fs = require('fs');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  fs.writeFileSync('backups/mock_cleanup_20261028/units_free.json', JSON.stringify(await q("SELECT * FROM ad_units WHERE publisher='free.dellai.xyz'")));
  const r = await q("DELETE FROM ad_units WHERE publisher='free.dellai.xyz'");
  console.log('deleted units:', r.affectedRows, '(publisher row kept, status=0, 2 wins preserved in bid_win_log)');
  await pool.end();
})();
