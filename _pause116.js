const mysql = require('mysql2/promise');
const fs = require('fs');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]); return r; };
  fs.writeFileSync('backups/mock_cleanup_20261028/campaign_116.json', JSON.stringify(await q("SELECT * FROM adv_campaign WHERE id=116")));
  // #116(¥5) 被 #117(¥12) 同定向完全压制：二价竞价下几乎不胜出、只稀释归因。可逆：status 1→0。
  const r = await q("UPDATE adv_campaign SET status=0 WHERE id=116 AND status=1");
  console.log('paused #116:', r.affectedRows, '（可逆：UPDATE adv_campaign SET status=1 WHERE id=116）');
  console.log(JSON.stringify(await q("SELECT id, name, status, target_cpm_micros FROM adv_campaign WHERE id IN (116,117)")));
  await pool.end();
})();
