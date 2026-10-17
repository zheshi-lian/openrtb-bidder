'use strict';
/* 暂停所有【非真实主体】账号的计划：
 * 历史演示/压测账号（dellai.xyz 自营广告主、partner-demo.com、RealLogBrand… 等）
 * 里有一批 ¥20 CPM、品类 'all' 的计划，producing_mode=0 → 三粒度判定测试态 → 零金额记账。
 * 它们会一直赢下竞价却不扣费，把真实客户（A/B 类）的曝光挤掉 —— 表现为"广告在投、媒体有分成、
 * 但广告主账上一分没少"，闭环验证永远差一口气。
 * 处理：非 A_internal / B_external 账号的计划全部 status=0（不影响其账号与余额，随时可恢复）。
 */
const mysql = require('mysql2/promise');
(async () => {
  const p = await mysql.createPool({ host: '127.0.0.1', port: 3306, user: 'test', password: 'test@fftime', database: 'zhuque', connectionLimit: 2 });
  const [rows] = await p.query(
    "SELECT id,advertiser,app_category,bid_value FROM adv_campaign WHERE status=1 " +
    "AND (advertiser='' OR advertiser NOT IN (SELECT scope FROM accounts WHERE account_class IN ('A_internal','B_external'))) ORDER BY id DESC LIMIT 20");
  console.log('将被暂停的非真实主体计划（前 20）:'); console.table(rows.map(r => ({ ...r, 出价元: +(Number(r.bid_value) || 0).toFixed(2) })));
  const [r] = await p.query(
    "UPDATE adv_campaign SET status=0 WHERE status=1 " +
    "AND (advertiser='' OR advertiser NOT IN (SELECT scope FROM accounts WHERE account_class IN ('A_internal','B_external')) " +
    "     OR advertiser NOT IN (SELECT scope FROM accounts WHERE type='advertiser'))");
  console.log('已暂停计划数:', r.affectedRows);
  const [keep] = await p.query(
    "SELECT id,advertiser,app_category,bid_value,target_cpm_micros FROM adv_campaign WHERE status=1 ORDER BY id DESC LIMIT 12");
  console.log('仍在投的计划（真实主体）:'); console.table(keep);
  await p.end();
})().catch(e => { console.error(e.message); process.exit(1); });
