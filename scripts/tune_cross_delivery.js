'use strict';
/* 让两个 App 的广告位上稳定出现【彼此】的广告（互相投放可见）：
 * ① 两个家庭日历客户的计划改为多品类 "education,productivity"（平台已支持多品类匹配），
 *    这样 productivity 请求下也能参竞 —— 否则 education 计划在 AI 写作助手的广告位上永远不出现；
 * ② B 类三个客户出价提到 ¥15/千次，A 类自营降到 ¥6，保证赢家是真实客户而不是自营；
 * ③ 目标 CPM 同步调整，避免 bid_floor 过滤把计划挡掉。
 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const B = ['DemoAI 写作助手（B 类示例客户）', 'vs83k6ex.qwenwork.host', '8tqmc7ak.qwenwork.host'];
  await p.query("UPDATE adv_campaign SET app_category='education,productivity' WHERE advertiser IN ('vs83k6ex.qwenwork.host','8tqmc7ak.qwenwork.host') AND status=1");
  await p.query('UPDATE adv_campaign SET bid_value=15, target_cpm_micros=15000000 WHERE advertiser IN (?,?,?) AND status=1', B);
  await p.query("UPDATE adv_campaign SET bid_value=6, target_cpm_micros=6000000 WHERE advertiser='AppLink 自营投放' AND status=1");
  const [rows] = await p.query(
    "SELECT id,advertiser,app_category,bid_value,target_cpm_micros,review_status,is_test,status FROM adv_campaign WHERE status=1 ORDER BY bid_value DESC LIMIT 10");
  console.table(rows);
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
