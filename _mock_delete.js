const mysql = require('mysql2/promise');
const fs = require('fs');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const bak = {};
  // ① 备份将删对象
  bak.campaigns = await q("SELECT * FROM adv_campaign WHERE id BETWEEN 118 AND 121");
  bak.creatives = await q("SELECT * FROM creatives WHERE campaign_id BETWEEN 118 AND 121");
  bak.campaign_creative = await q("SELECT * FROM campaign_creative WHERE campaign_id BETWEEN 118 AND 121");
  bak.units_mvpg = await q("SELECT * FROM ad_units WHERE ad_unit_id REGEXP '^au_mvpg'");
  fs.writeFileSync('backups/mock_cleanup_20261028/backup.json', JSON.stringify(bak, null, 1));
  console.log('backup rows:', bak.campaigns.length, bak.creatives.length, bak.campaign_creative.length, bak.units_mvpg.length);
  // ② 确认零消耗后再删
  const wins = await q("SELECT COUNT(*) n FROM bid_win_log WHERE campaign_id BETWEEN 118 AND 121");
  const led = await q("SELECT COUNT(*) n FROM adv_ledger WHERE campaign_id BETWEEN 118 AND 121");
  console.log('pre-delete check wins/ledger:', wins[0].n, led[0].n);
  if (wins[0].n > 0 || led[0].n > 0) { console.log('ABORT: test campaigns have wins/ledger'); await pool.end(); return; }
  const r1 = await q("DELETE FROM campaign_creative WHERE campaign_id BETWEEN 118 AND 121");
  const r2 = await q("DELETE FROM creatives WHERE campaign_id BETWEEN 118 AND 121");
  const r3 = await q("DELETE FROM adv_campaign WHERE id BETWEEN 118 AND 121 AND is_test=1");
  const r4 = await q("DELETE FROM ad_units WHERE ad_unit_id REGEXP '^au_mvpg' AND name LIKE '评测%'");
  console.log('deleted:', JSON.stringify(r1), JSON.stringify(r2), JSON.stringify(r3), JSON.stringify(r4));
  // ③ 复核
  const after = await q("SELECT COUNT(*) n FROM adv_campaign WHERE is_test=1 AND status=1");
  const afterU = await q("SELECT COUNT(*) n FROM ad_units WHERE ad_unit_id REGEXP '^au_mvpg'");
  console.log('after: test campaigns live =', after[0].n, '| mvpg units =', afterU[0].n);
  await pool.end();
})();
