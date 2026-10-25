// 清理本次线上走查创建的测试账号与充值申请单（默认 DRY RUN，APPLY=1 才真删）
// 用法: node scripts/cleanup_walk_accounts.js         （只看）
//       APPLY=1 node scripts/cleanup_walk_accounts.js （真删）
const fs = require('fs'), path = require('path'), mysql = require('mysql2/promise');
try {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^\s*([\w.-]+)\s*=\s*(.*)\s*$/); if (m) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch (e) {}
const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
  database: process.env.DB_NAME || 'zhuque', connectionLimit: 4
});
(async () => {
  const like = 'walk%@demo.dev';
  const [accts] = await pool.query("SELECT id,type,username,scope,created_at FROM accounts WHERE username LIKE ?", [like]);
  const [reqs] = await pool.query("SELECT id,advertiser,amount_cny,status FROM adv_recharge_request WHERE advertiser LIKE 'walk%'");
  console.log('待清理账号', accts.length, '待清理充值申请', reqs.length);
  console.table(accts); console.table(reqs);
  if (process.env.APPLY !== '1') { console.log('\nDRY RUN（APPLY=1 才真删）'); process.exit(0); }
  const [d1] = await pool.query("DELETE FROM accounts WHERE username LIKE ?", [like]);
  const [d2] = await pool.query("DELETE FROM adv_recharge_request WHERE advertiser LIKE 'walk%'");
  await pool.query("DELETE FROM advertiser_profile WHERE advertiser LIKE 'walk%'").catch(() => {});
  await pool.query("DELETE FROM adv_balance WHERE advertiser LIKE 'walk%'").catch(() => {});
  await pool.query("DELETE FROM advertiser_settings WHERE advertiser LIKE 'walk%'").catch(() => {});
  console.log('已删除账号', d1.affectedRows, '充值申请', d2.affectedRows);
  process.exit(0);
})();
