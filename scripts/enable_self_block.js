'use strict';
/* 让每个 App 的广告位上出现【别人】的广告（不是自己投自己）：
 * 用平台真实的「媒体屏蔽广告主」能力（pub_advertiser_block）把每个域名自己的广告主屏蔽掉。
 * 这同时演示了产品功能：媒体有权拉黑某个广告主，其全部计划不参与本站竞价。
 *   aiwriter.demo.app  → 屏蔽「AI 写作助手」自己
 *   familyhw.demo.app  → 屏蔽「AI 写作助手」+「家庭作业本」（它是同一家的另一个 App）
 *   两个家庭日历客户不屏蔽任何人 → 它们的广告可以出现在前两个 App 上
 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const rules = [
    ['aiwriter.demo.app', 'DemoAI 写作助手（B 类示例客户）', '演示：本站不接自己的广告，让位给真实第三方广告主'],
    ['familyhw.demo.app', 'DemoAI 写作助手（B 类示例客户）', '演示：同一家的另一个 App，交叉投放不计入真实跨主体'],
    ['familyhw.demo.app', '家庭作业本（B 类示例客户）', '演示：本站不接自己的广告，让位给真实第三方广告主'],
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
