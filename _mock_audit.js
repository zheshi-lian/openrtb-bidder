const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql, p) => { try { const [r] = await pool.query(sql, p || []); return r; } catch (e) { return { err: e.message }; } };
  const out = {};
  out.accounts_all = await q("SELECT id, type, scope, username, account_class, status FROM accounts WHERE username LIKE '%test%' OR username LIKE '%demo%' OR username LIKE '%模拟%' OR producing_mode='demo' ORDER BY id");
  out.test_campaigns = await q("SELECT id, name, advertiser, status, is_test, budget_micros FROM adv_campaign WHERE is_test=1 OR name LIKE '%test%' OR name LIKE '%demo%' OR name LIKE '%模拟%'");
  out.test_wins = await q("SELECT COUNT(*) n FROM bid_win_log WHERE is_test=1");
  out.test_ledger = await q("SELECT COUNT(*) n, SUM(charge_micros) chg FROM adv_ledger WHERE is_test=1");
  out.test_imp = await q("SELECT COUNT(*) n FROM ad_imp WHERE is_test=1");
  out.creatives_test = await q("SELECT COUNT(*) n FROM adv_creative c JOIN adv_campaign k ON c.campaign_id=k.id WHERE k.is_test=1");
  out.pub44 = await q("SELECT id, username, scope, status, api_key IS NOT NULL AS has_key FROM accounts WHERE id=44");
  out.units = await q("SELECT id, name, publisher_id, format, status FROM ad_units WHERE publisher_id=44 ORDER BY id");
  out.campaigns_live = await q("SELECT id, name, status, target_units FROM adv_campaign WHERE status=1");
  out.analytics_sessions = await q("SELECT COUNT(*) n, MIN(d) mn, MAX(d) mx FROM (SELECT 1 AS d FROM dual) x").catch(()=>null);
  console.log(JSON.stringify(out, null, 1));
  await pool.end();
})();
