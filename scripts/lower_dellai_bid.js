'use strict';
/* 把 dellai.xyz 的自营计划出价降到 ¥5/千次：
 * 它出价 ¥20 且品类是 'all'，任何请求都赢，但它作为广告主【没有 advertiser 类型账号】→
 * producing=0 → 三粒度判定为测试态 → 零金额记账。结果是"广告照投、广告主不扣费"，
 * 激励演示里就没法证明"广告主真实付了钱"。降价后由 B 类真实客户（¥12、producing=1）胜出。 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [r] = await p.query("UPDATE adv_campaign SET bid_value=5, target_cpm_micros=5000000 WHERE advertiser='dellai.xyz' AND status=1");
  console.log('已降价，影响行数:', r.affectedRows);
  const [c] = await p.query("SELECT id,advertiser,app_category,bid_value,target_cpm_micros FROM adv_campaign WHERE status=1 AND bid_value>=8 ORDER BY bid_value DESC LIMIT 8");
  console.table(c);
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
