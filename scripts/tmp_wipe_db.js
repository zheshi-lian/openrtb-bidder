'use strict';
// 全清业务表（保留配置/ RBAC / 模型参考表），备份 + 重建 admin。破坏性，需 --apply 才执行。
const fs = require('fs'), path = require('path');
const _ep = path.join(__dirname, '..', '.env');
if (fs.existsSync(_ep)) {
  for (const line of fs.readFileSync(_ep, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#') || line.trim() === '') continue;
    if (process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const security = require('../security');
const mysql = require('mysql2/promise');
const APPLY = process.argv.includes('--apply');
const DB = process.env.DB_NAME || 'zhuque';

// 保留：系统配置 + RBAC/参考表 + 模型参考（非业务脏数据，清掉会破坏 admin 权限或基线）
const PRESERVE = new Set([
  'system_config', 'permission', 'role', 'role_permission', 'user_role', 'menu',
  'rule', 'template', 'proof_card', 'ml_calibration', 'ml_feature_ref',
]);

function escSql(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? '1' : '0';
  if (Buffer.isBuffer(v)) return '0x' + v.toString('hex');
  return "'" + String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r') + "'";
}

(async () => {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'test', password: process.env.DB_PASSWORD || 'test@fftime',
    database: DB, connectionLimit: 5, charset: 'utf8mb4',
  });
  const [tables] = await pool.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema=? AND table_type='BASE TABLE'", [DB]);
  const names = tables.map(t => t.table_name || t.TABLE_NAME);
  const toWipe = names.filter(n => !PRESERVE.has(n));
  console.log('库内表总数:', names.length, '  将清空:', toWipe.length, '  保留:', [...PRESERVE].filter(p => names.includes(p)).join(', '));
  if (!APPLY) {
    console.log('\n[DRY-RUN] 以下表将被 TRUNCATE（保留上述配置表）：');
    console.log('  ' + toWipe.join('\n  '));
    console.log('\n确认无误后加 --apply 执行（执行前会先导出逻辑备份到 backup_pre_wipe_*.sql）。');
    await pool.end();
    return;
  }

  // 1) 逻辑备份
  const bf = 'backup_pre_wipe_' + new Date().toISOString().replace(/[:.]/g, '-') + '.sql';
  const out = fs.createWriteStream(bf, { encoding: 'utf8' });
  out.write('-- AppLink 清库前逻辑备份  ' + new Date().toISOString() + '\n-- DB=' + DB + '\nSET FOREIGN_KEY_CHECKS=0;\n');
  for (const t of names) {
    try {
      const [rows] = await pool.query('SELECT * FROM `' + t + '`');
      if (!rows.length) continue;
      const cols = Object.keys(rows[0]);
      let sql = 'INSERT INTO `' + t + '` (`' + cols.join('`,`') + '`) VALUES\n';
      sql += rows.map(r => '  (' + cols.map(c => escSql(r[c])).join(',') + ')').join(',\n') + ';\n';
      out.write('\n-- ' + t + ' (' + rows.length + ' rows)\n' + sql);
    } catch (e) { out.write('\n-- SKIP ' + t + ': ' + e.message + '\n'); }
  }
  out.write('SET FOREIGN_KEY_CHECKS=1;\n');
  await new Promise(r => out.end(r));
  console.log('[备份] 已导出', bf);

  // 2) 清空业务表
  await pool.query('SET FOREIGN_KEY_CHECKS=0');
  let total = 0;
  for (const t of toWipe) {
    try { const [r] = await pool.query('TRUNCATE TABLE `' + t + '`'); total++; }
    catch (e) { console.log('  跳过', t, e.message); }
  }
  await pool.query('SET FOREIGN_KEY_CHECKS=1');
  console.log('[已清空]', total, '张表');

  // 3) 重建 admin（与服务端 server.js:2624 完全一致：ADMIN_PASS 派生口令 + INSERT）
  const adminPass = process.env.ADMIN_PASS || 'admin123';
  const adminUser = process.env.ADMIN_USER || 'admin';
  await pool.query(
    "INSERT INTO accounts (type,username,pass_hash,scope,display,status,account_code) VALUES (?,?,?,?,?,1,?)",
    ['admin', adminUser, security.hashPwd(adminPass), '*', '超级管理员', 'ADM-RESET01']
  );
  console.log('[已重建] admin 账号 username=' + adminUser + ' 口令=ADMIN_PASS(见 .env)');
  await pool.end();
  console.log('\n下一步：\n  node scripts/build_real_accounts.js --apply\n  node scripts/reset_demo.js --apply\n  node scripts/seed_demo_data.js --apply\n然后验证登录。');
})().catch(async e => { console.error('[失败]', e.message); process.exit(1); });
