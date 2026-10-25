// 清理 2026-10-20 误补的 source='migration' / 'test_grant' 流水（金额算错：补了当前余额而非历史总额），
// 然后由 backfill_balance_source.js 重新按真实差额补记。
// 用法: node scripts/cleanup_bad_migration_flow.js          （预览）
//       APPLY=1 node scripts/cleanup_bad_migration_flow.js （执行）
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
  const [rows] = await pool.query("SELECT id, advertiser, amount_micros, note, created_at FROM adv_recharge WHERE source IN ('migration','test_grant') ORDER BY id DESC");
  console.log('误补流水 ' + rows.length + ' 条，合计 ¥' + cny(rows.reduce((s, r) => s + Number(r.amount_micros), 0)).toFixed(4));
  rows.slice(0, 10).forEach(r => console.log('  #' + r.id + ' ' + r.advertiser + ' ¥' + cny(r.amount_micros).toFixed(2) + ' | ' + String(r.note || '').slice(0, 40)));
  if (process.env.APPLY !== '1') { console.log('\nDRY RUN（APPLY=1 才删除）'); process.exit(0); }
  const [r] = await pool.query("DELETE FROM adv_recharge WHERE source IN ('migration','test_grant')");
  console.log('已删除 ' + r.affectedRows + ' 条。接下来请执行：node scripts/backfill_balance_source.js（预览）→ APPLY=1 ...（写入）');
  process.exit(0);
})().catch(e => { console.error('异常：', e.message); process.exit(1); });
