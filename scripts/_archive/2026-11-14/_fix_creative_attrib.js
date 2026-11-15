'use strict';
// _fix_creative_attrib.js —— 创意计数器存量对账（2026-11-04，一次性，可安全重跑）
//
// 背景（两处归因 bug 修复后的存量清洗）：
//   ① 双计：win 路径 bump(imp,'impressions') + credit(impressions:1) 各计一次
//      → creatives.impressions 恒为真实胜出的 2 倍（实测 4/4 素材精确 2×）；
//   ② 互动错归因：rewarded 位"互动解锁优先"改写 crid 发生在落库/记账之后
//      → 互动曝光被记到视频素材头上（历史行无法回溯还原，自修复时刻起归因正确）。
//
// 本脚本把 creatives 的 impressions/clicks/conversions/spend_micros 从事实源
// （bid_win_log billable=1 + conv_log 按 imp_id 归因）整体重建，一次性抹平双计。
// 之后线上增量：曝光=credit 单计（rewarded 尾部归一后）、点击/转化=bump 单计。
//
// 用法：node _fix_creative_attrib.js   （改完 routes_ssp 归因逻辑后跑一次；不必重启）

const fs = require('fs'), path = require('path');
for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const mysql = require('mysql2/promise');

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST, port: +process.env.DB_PORT || 3306,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    connectionLimit: 3,
  });
  const q = (s, p) => pool.query(s, p).then(r => r[0]);

  const [before] = await q("SELECT SUM(impressions) imp, SUM(clicks) clk, SUM(conversions) cv FROM creatives WHERE impressions>0 OR clicks>0 OR conversions>0");
  console.log('[attrib] 修复前合计: imp=' + before.imp + ' clk=' + before.clk + ' cv=' + before.cv);

  // 事实源重建：曝光=.billable 胜出行（is_test=0，测试流量不进生产计数）；点击/转化=conv_log 经胜出行 imp 归因；花费=胜出行价
  const [r] = await pool.query(
    `UPDATE creatives c SET
       impressions   = (SELECT COUNT(*) FROM bid_win_log b WHERE b.creative_id = c.id AND b.billable = 1 AND b.is_test = 0),
       spend_micros  = (SELECT COALESCE(SUM(b.price_micros),0) FROM bid_win_log b WHERE b.creative_id = c.id AND b.billable = 1 AND b.is_test = 0),
       clicks        = (SELECT COUNT(*) FROM conv_log cl WHERE cl.type='click' AND EXISTS
                          (SELECT 1 FROM bid_win_log b WHERE b.creative_id = c.id AND b.imp_id = cl.imp_id AND b.is_test = 0)),
       conversions   = (SELECT COUNT(*) FROM conv_log cv WHERE cv.type='conversion' AND EXISTS
                          (SELECT 1 FROM bid_win_log b WHERE b.creative_id = c.id AND b.imp_id = cv.imp_id AND b.is_test = 0))`);
  console.log('[attrib] 重建行数: ' + r.affectedRows);

  const [after] = await q("SELECT SUM(impressions) imp, SUM(clicks) clk, SUM(conversions) cv FROM creatives");
  console.log('[attrib] 修复后合计: imp=' + after.imp + ' clk=' + after.clk + ' cv=' + after.cv);
  console.log('[attrib] 注：历史互动解锁曝光无法逐行回溯（adm 未落库），其归因仍留在原视频素材名下；自本修复起互动归因正确。');
  await pool.end();
  process.exit(0);
})().catch(e => { console.error('[attrib] FATAL', e.message); process.exit(1); });
