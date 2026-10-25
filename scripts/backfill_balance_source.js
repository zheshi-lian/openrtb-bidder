// 历史余额来源回填：给"有余额但 adv_recharge 没有任何流水"的主体补一条可追溯的期初记录。
// 只补差额，绝不改动 adv_balance 本身（不造钱、不改数）。
// 用法: node scripts/backfill_balance_source.js          （预览，不写）
//       APPLY=1 node scripts/backfill_balance_source.js （写入）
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
  const [rows] = await pool.query(`
    SELECT b.advertiser, b.balance_micros bal,
           COALESCE((SELECT SUM(r.amount_micros) FROM adv_recharge r WHERE r.advertiser=b.advertiser),0) rec,
           COALESCE((SELECT SUM(l.charge_micros) FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id
                      WHERE c.advertiser=b.advertiser AND l.billable=1 AND l.insufficient=0),0) chg
      FROM adv_balance b WHERE b.balance_micros <> 0 ORDER BY b.balance_micros DESC`);
  const gap = rows.filter(r => (Number(r.rec) - Number(r.chg) - Number(r.bal)) !== 0);
  console.log('有余额的主体 ' + rows.length + ' 个；账实不符 ' + gap.length + ' 个');
  let total = 0;
  gap.forEach(r => {
    const diff = Number(r.bal) - (Number(r.rec) - Number(r.chg));
    total += diff;
    console.log('  ' + r.advertiser.padEnd(34) + ' 需补记 ¥' + cny(diff).toFixed(4) + '（当前余额 ¥' + cny(r.bal).toFixed(4) + '）');
  });
  console.log('合计补记 ¥' + cny(total).toFixed(4) + '（记为 source=legacy_opening，即"2026-10-20 前由脚本/迁移直接写入、当时未留流水"）');
  if (process.env.APPLY !== '1') { console.log('\nDRY RUN（APPLY=1 才写入）'); process.exit(0); }
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    for (const r of gap) {
      const diff = Number(r.bal) - (Number(r.rec) - Number(r.chg));
      if (diff === 0) continue;
      await conn.query('INSERT INTO adv_recharge (advertiser,amount_micros,operator,note,source) VALUES (?,?,?,?,?)',
        [r.advertiser, diff, 'system',
          (diff > 0 ? '期初余额补记（历史脚本直写，2026-10-20 审计回填）' : '期初差额冲销（历史多记，2026-10-20 审计回填）'), 'legacy_opening']);
    }
    await conn.commit();
    console.log('已写入 ' + gap.length + ' 条补记流水。');
  } catch (e) { await conn.rollback(); console.error('失败：', e.message); process.exitCode = 1; }
  finally { conn.release(); }
  process.exit(0);
})().catch(e => { console.error('异常：', e.message); process.exit(1); });
