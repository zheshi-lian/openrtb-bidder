const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const out = {};
  out.campaigns = await q("SELECT id, name, advertiser, status, review_status, is_test, target_cpm_micros, budget_micros, os, device_type, creative_html IS NOT NULL AND creative_html<>'' AS has_html FROM adv_campaign ORDER BY id DESC LIMIT 12");
  out.accounts = await q("SELECT type, scope, username, producing_mode, status FROM accounts ORDER BY id DESC LIMIT 12");
  out.adv_balance = await q("SELECT advertiser, balance_micros FROM adv_balance ORDER BY advertiser");
  out.ledger = await q("SELECT COUNT(*) n, SUM(billable=1) billable, SUM(charge_micros) chg, SUM(insufficient=1) ins FROM adv_ledger");
  out.ledgerRecent = await q("SELECT campaign_id, imp_id, req_id, charge_micros, billable, insufficient FROM adv_ledger ORDER BY id DESC LIMIT 8");
  out.wins = await q("SELECT COUNT(*) n, SUM(is_test=0) real_n, SUM(price_micros) p FROM bid_win_log");
  out.winsRecent = await q("SELECT campaign_id, imp_id, price_micros, is_test, billable FROM bid_win_log ORDER BY id DESC LIMIT 8");
  out.daily = await q("SELECT campaign_id, d, micros FROM daily_spend ORDER BY d DESC LIMIT 8");
  console.log(JSON.stringify(out, null, 1));
  await pool.end();
})();
