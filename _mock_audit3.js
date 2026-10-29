const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const out = {};
  out.mvn_units = await q("SELECT ad_unit_id, name, format, status, publisher, floor_cny FROM ad_units WHERE ad_unit_id REGEXP '^au_(mvn|mvp)' ORDER BY ad_unit_id");
  out.camp118_creatives = await q("SHOW COLUMNS FROM campaign_creative");
  out.creative_118 = await q("SELECT campaign_id, COUNT(*) n FROM creatives WHERE campaign_id BETWEEN 118 AND 121 GROUP BY campaign_id").catch(e=>({err:e.message}));
  out.campaign_creative_118 = await q("SELECT campaign_id, COUNT(*) n FROM campaign_creative WHERE campaign_id BETWEEN 118 AND 121 GROUP BY campaign_id").catch(e=>({err:e.message}));
  out.test_ledger = await q("SELECT COUNT(*) n, SUM(charge_micros) chg FROM adv_ledger WHERE campaign_id BETWEEN 118 AND 121");
  out.test_wins = await q("SELECT COUNT(*) n, SUM(price_micros) p FROM bid_win_log WHERE campaign_id BETWEEN 118 AND 121");
  out.win_notice_118 = await q("SELECT COUNT(*) n FROM win_notice WHERE campaign_id BETWEEN 118 AND 121").catch(e=>({err:e.message}));
  out.daily_spend_118 = await q("SELECT * FROM daily_spend WHERE campaign_id BETWEEN 118 AND 121").catch(e=>({err:e.message}));
  console.log(JSON.stringify(out, null, 1));
  await pool.end();
})();
