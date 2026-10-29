const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const out = {};
  out.units_pub44 = await q("SELECT ad_unit_id, name, format, status, floor_cny FROM ad_units WHERE publisher='lihuan_3920@163.com' ORDER BY id");
  out.units_demo = await q("SELECT ad_unit_id, name, format, status, publisher FROM ad_units WHERE publisher LIKE 'demo%' OR publisher='demo-media@dellai.xyz'");
  out.camp118_creatives = await q("SELECT id, campaign_id, format, LEFT(IFNULL(content,''),30) c FROM campaign_creative WHERE campaign_id BETWEEN 118 AND 121");
  out.creative_cnt_118 = await q("SELECT campaign_id, COUNT(*) n FROM creative WHERE campaign_id BETWEEN 118 AND 121 GROUP BY campaign_id").catch(e=>({err:e.message}));
  out.test_ledger = await q("SELECT COUNT(*) n, SUM(charge_micros) chg FROM adv_ledger WHERE campaign_id BETWEEN 118 AND 121");
  out.test_wins2 = await q("SELECT COUNT(*) n, SUM(price_micros) p FROM bid_win_log WHERE campaign_id BETWEEN 118 AND 121");
  out.accounts_demo_deps = await q("SELECT COUNT(*) n FROM ad_units WHERE publisher='demo-media@dellai.xyz'");
  out.mock_keys = await q("SHOW TABLES");
  console.log(JSON.stringify(out, null, 1));
  await pool.end();
})();
