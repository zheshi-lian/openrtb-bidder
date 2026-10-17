#!/usr/bin/env node
// 给「剩余未绑定素材的计划」自动补一支已审素材（与 server.js 的 /api/admin/bind-remaining-creatives 同逻辑）。
// 直接连库执行，无需起服务；可重复运行（幂等：只处理仍缺计划级已审素材的计划）。
//
// 用法： node scripts/bind_remaining_creatives.js
// 环境变量（同 server.js 默认值）：DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / DB_NAME
const mysql = require('mysql2/promise');
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test',
  password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque',
  waitForConnections: true, connectionLimit: 5,
});

(async () => {
  try {
    const [unbound] = await pool.query(`
      SELECT c.id, c.name, c.advertiser, c.landing_url, c.creative_html
      FROM adv_campaign c
      WHERE NOT EXISTS (
        SELECT 1 FROM creatives cr WHERE cr.campaign_id=c.id AND cr.creative_status='approved'
      )`);
    console.log('未绑定素材（缺计划级已审素材）的计划数：', unbound.length);
    let n = 0;
    for (const c of unbound) {
      const landing = String(c.landing_url || '');
      const safeName = String(c.name || ('计划#' + c.id)).replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const html = (c.creative_html && String(c.creative_html).trim())
        ? c.creative_html
        : '<div style="padding:16px;background:#3b82f6;color:#fff;border-radius:10px;font-size:15px">' + safeName + ' · 点击了解更多</div>';
      const title = '自动绑定·' + safeName;
      const [r] = await pool.query(
        "INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,landing_url,width,height,creative_status) VALUES (?,?,'any','html',?,?,?,0,0,'approved')",
        [c.advertiser, c.id, title, html, landing]);
      await pool.query('UPDATE adv_campaign SET creative_id=? WHERE id=?', [r.insertId, c.id]);
      console.log('  绑定 campaign#' + c.id + ' (' + safeName + ') -> creative#' + r.insertId);
      n++;
    }
    console.log('完成：共为 ' + n + ' 个计划绑定素材。');
  } catch (e) {
    console.error('失败：', e.message);
    process.exitCode = 1;
  } finally {
    await pool.end().catch(() => {});
  }
})();
