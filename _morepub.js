const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  for (const d of ['realops-demo.com','stargrow-lab.com']) {
    const w = await q("SELECT COUNT(*) n FROM bid_win_log WHERE publisher=?", [d]);
    const u = await q("SELECT COUNT(*) n, GROUP_CONCAT(name) names FROM ad_units WHERE publisher=?", [d]);
    const led = await q("SELECT COUNT(*) n FROM media_ledger WHERE publisher=?", [d]).catch(e=>[{err:e.message}]);
    console.log(d, 'wins:', w[0].n, 'units:', u[0].n, u[0].names, 'media_ledger:', JSON.stringify(led[0]));
  }
  await pool.end();
})();
