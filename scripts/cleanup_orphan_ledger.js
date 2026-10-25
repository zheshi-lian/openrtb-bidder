// 孤儿账务清理：删掉"账号已不存在"的 adv_recharge / adv_balance / adv_recharge_request 残留。
// 这些是历次测试账号被删后留下的流水，会让"余额=充值−扣费"的核对永远差一笔。
// 只清理【accounts 表里已无对应主体】的记录，不动任何真实客户的数据。
// 用法: node scripts/cleanup_orphan_ledger.js          （预览）
//       APPLY=1 node scripts/cleanup_orphan_ledger.js （执行）
const fs = require('fs'), path = require('path');
const envPath = path.join(__dirname, '..', '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
  const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/); if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
});
const mysql = require('mysql2/promise');
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 4
});
const cny = m => (Number(m) || 0) / 1e6;
(async () => {
  // 主体存在的判定：accounts.scope（advertiser）或 adv_campaign.advertiser 任一命中即视为有效
  const [orphRec] = await pool.query(`SELECT r.id, r.advertiser, r.amount_micros, r.note FROM adv_recharge r
    WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.scope=r.advertiser AND a.type='advertiser')
      AND NOT EXISTS (SELECT 1 FROM adv_campaign c WHERE c.advertiser=r.advertiser)`);
  const [orphBal] = await pool.query(`SELECT b.advertiser, b.balance_micros FROM adv_balance b
    WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.scope=b.advertiser AND a.type='advertiser')
      AND NOT EXISTS (SELECT 1 FROM adv_campaign c WHERE c.advertiser=b.advertiser)`);
  const [orphReq] = await pool.query(`SELECT q.id, q.advertiser, q.amount_cny FROM adv_recharge_request q
    WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.scope=q.advertiser AND a.type='advertiser')
      AND NOT EXISTS (SELECT 1 FROM adv_campaign c WHERE c.advertiser=q.advertiser)`);
  console.log('孤儿充值流水 ' + orphRec.length + ' 条，孤儿余额 ' + orphBal.length + ' 条，孤儿充值申请 ' + orphReq.length + ' 条');
  orphRec.forEach(r => console.log('  流水#' + r.id + ' ' + r.advertiser + ' ¥' + cny(r.amount_micros).toFixed(2) + ' | ' + String(r.note || '').slice(0, 40)));
  orphBal.forEach(r => console.log('  余额 ' + r.advertiser + ' ¥' + cny(r.balance_micros).toFixed(2)));
  if (process.env.APPLY !== '1') { console.log('\nDRY RUN（APPLY=1 才删除）'); process.exit(0); }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const ids = orphRec.map(r => r.id);
    if (ids.length) await conn.query('DELETE FROM adv_recharge WHERE id IN (' + ids.map(() => '?').join(',') + ')', ids);
    for (const b of orphBal) await conn.query('DELETE FROM adv_balance WHERE advertiser=?', [b.advertiser]);
    for (const q of orphReq) await conn.query('DELETE FROM adv_recharge_request WHERE id=?', [q.id]);
    await conn.commit();
    console.log('已清理：流水 ' + ids.length + ' 条、余额 ' + orphBal.length + ' 条、申请 ' + orphReq.length + ' 条');
  } catch (e) { await conn.rollback(); console.error('失败：', e.message); process.exitCode = 1; }
  finally { conn.release(); }
  process.exit(0);
})().catch(e => { console.error('异常：', e.message); process.exit(1); });
