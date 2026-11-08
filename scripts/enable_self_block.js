'use strict';
/* demo 演示脚本：给 aiwriter.demo.app / familyhw.demo.app 配 pub_advertiser_block，
 * 让这几个 demo 域名的广告位上出现其它主体的广告，用来演示「媒体可拉黑广告主」功能。
 * ⚠ 这些规则只针对 demo 主体，不是平台口径：跨产品 / 跨主体交叉投放是有价值的，
 *   平台不禁止自营产品互相投放；是否屏蔽由媒体自己在后台决定。
 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const rules = [
    ['aiwriter.demo.app', 'DemoAI 写作助手（B 类示例客户）', 'demo 演示：屏蔽自家广告主，让位给其它主体'],
    ['familyhw.demo.app', 'DemoAI 写作助手（B 类示例客户）', 'demo 演示：屏蔽同主体另一个 App'],
    ['familyhw.demo.app', '家庭作业本（B 类示例客户）', 'demo 演示：屏蔽自家广告主，让位给其它主体'],
  ];
  for (const [pub, adv, reason] of rules) {
    // 注意：pub_advertiser_block 只有 (id,publisher,advertiser,reason,created_by,created_at)，没有 enabled/note
    await p.query(
      `INSERT INTO pub_advertiser_block (publisher,advertiser,reason,created_by) VALUES (?,?,?,?)
       ON DUPLICATE KEY UPDATE reason=VALUES(reason)`,
      [pub, adv, reason, 'demo-script']
    ).catch(e => console.log('跳过', pub, adv, e.message));
  }
  const [rows] = await p.query('SELECT publisher, advertiser, reason FROM pub_advertiser_block ORDER BY publisher');
  console.table(rows);
  // 顺带把无广告主类型账号的计划停掉（producing=0，只会零金额记账却抢曝光）
  const [r] = await p.query("UPDATE adv_campaign SET status=0 WHERE status=1 AND advertiser NOT IN (SELECT scope FROM accounts WHERE type='advertiser')");
  console.log('暂停无广告主账号的计划数:', r.affectedRows);
  const [keep] = await p.query("SELECT id,advertiser,app_category,bid_value FROM adv_campaign WHERE status=1 ORDER BY bid_value DESC LIMIT 8");
  console.log('在投计划:'); console.table(keep);
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
