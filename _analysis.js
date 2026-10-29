const mysql = require('mysql2/promise');
(async () => {
  const pool = mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', charset: 'utf8mb4' });
  const q = async (sql,p) => { const [r] = await pool.query(sql,p||[]).catch(e=>[{err:e.message}]); return r; };
  const out = {};
  // 按单元 90 天真实变现
  out.by_unit = await q(`SELECT ad_unit_id u, ad_format f, COUNT(*) wins, SUM(price_micros)/1e6 cny,
      SUM(billable=1) billed, ROUND(AVG(CASE WHEN billable=1 THEN price_micros END)/1e6,2) avg_cpm
    FROM bid_win_log WHERE is_test=0 AND created_at>DATE_SUB(NOW(),INTERVAL 90 DAY)
    GROUP BY ad_unit_id, ad_format ORDER BY cny DESC`);
  // 按天趋势
  out.daily = await q(`SELECT DATE(created_at) d, COUNT(*) wins, SUM(price_micros)/1e6 cny
    FROM bid_win_log WHERE is_test=0 AND created_at>DATE_SUB(NOW(),INTERVAL 14 DAY)
    GROUP BY DATE(created_at) ORDER BY d DESC LIMIT 14`);
  // 计划维度
  out.by_campaign = await q(`SELECT c.id, c.name, COUNT(w.id) wins, SUM(w.price_micros)/1e6 cny
    FROM adv_campaign c LEFT JOIN bid_win_log w ON w.campaign_id=c.id AND w.is_test=0 AND w.created_at>DATE_SUB(NOW(),INTERVAL 90 DAY)
    WHERE c.status=1 GROUP BY c.id ORDER BY cny DESC`);
  // 素材形态覆盖（banner/mrec no_fill 坑检查）
  out.materials = await q(`SELECT c.id camp, c2.format, COUNT(*) n FROM adv_campaign c
    JOIN campaign_creative cc ON cc.campaign_id=c.id JOIN creatives c2 ON c2.id=cc.creative_id
    WHERE c.status=1 GROUP BY c.id, c2.format ORDER BY c.id`);
  console.log(JSON.stringify(out,null,1));
  await pool.end();
})();
