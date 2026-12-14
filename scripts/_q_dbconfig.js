// scripts/_q_dbconfig.js — 只读：数据库的落盘/日志相关设置、数据目录、当前账号权限
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
(async () => {
  const conn = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'zhuque' });
  const [[v]] = await conn.query('SELECT VERSION() v, NOW() now, @@datadir datadir, @@basedir basedir, @@log_error log_error, @@port port, @@read_only ro');
  console.log('版本', v.v, '｜时间', v.now, '｜端口', v.port, '｜datadir', v.datadir, '｜basedir', v.basedir, '｜错误日志', v.log_error);
  const [rows] = await conn.query("SHOW VARIABLES WHERE Variable_name IN ('innodb_flush_log_at_trx_commit','sync_binlog','log_bin','binlog_format','binlog_row_image','expire_logs_days','binlog_expire_logs_seconds','innodb_io_capacity','innodb_io_capacity_max','innodb_flush_method','innodb_buffer_pool_size','innodb_log_file_size','innodb_redo_log_capacity','innodb_lock_wait_timeout','innodb_thread_concurrency','max_connections','server_id','gtid_mode','innodb_flush_neighbors','innodb_page_cleaners','innodb_buffer_pool_instances','innodb_doublewrite','innodb_support_xa','log_replica_updates','relay_log','innodb_autoinc_lock_mode','transaction_isolation','innodb_print_all_deadlocks')");
  for (const r of rows) console.log('  ' + String(r.Variable_name).padEnd(36), r.Value);
  const [g] = await conn.query('SHOW GRANTS');
  console.log('当前账号权限：');
  for (const r of g) console.log('  ' + String(r[r.Grants_for_user || Object.keys(r)[0]]).replace(/\s+/g, ' '));
  try {
    const [b] = await conn.query('SHOW BINARY LOGS');
    console.log('二进制日志文件', b.length, '个，合计', (b.reduce((a, x) => a + Number(x.File_size), 0) / 1048576).toFixed(1), 'MB');
  } catch (e) { console.log('二进制日志列表不可读：', e.code); }
  try {
    const [pl] = await conn.query("SELECT PLUGIN_NAME, PLUGIN_STATUS FROM information_schema.PLUGINS WHERE PLUGIN_NAME LIKE '%semi%' OR PLUGIN_NAME LIKE '%rpl%'");
    console.log('复制相关插件', JSON.stringify(pl));
  } catch (e) {}
  await conn.end();
})().catch((e) => { console.error(e && e.message); process.exit(2); });
