// scripts/_q_bp.js — 只读：InnoDB 缓冲池页占用与读/淘汰计数快照（间隔前后各一次，看谁在涨）
'use strict';
const fs = require('fs'); const path = require('path'); const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const snap = async () => { const [rows] = await db.query("SHOW GLOBAL STATUS WHERE Variable_name LIKE 'Innodb_buffer_pool_page%' OR Variable_name LIKE 'Innodb_buffer_pool_read%' OR Variable_name LIKE 'Innodb_buffer_pool_evict%' OR Variable_name LIKE 'Innodb_buffer_pool_wait%' OR Variable_name LIKE 'Innodb_buffer_pool_pages%' OR Variable_name IN ('Innodb_pages_read','Innodb_pages_written','Innodb_pages_created')"); return Object.fromEntries(rows.map((r) => [r.Variable_name, Number(r.Value)])); };
  const a = await snap(); await new Promise((r) => setTimeout(r, 3000)); const b = await snap();
  for (const k of Object.keys(b).sort()) console.log(k.padEnd(56), String(b[k]).padStart(12), b[k] - a[k] ? '  (3 秒内 +' + (b[k] - a[k]) + ')' : '');
  const [[c]] = await db.query('SELECT @@innodb_buffer_pool_size/@@innodb_page_size pool_pages, @@innodb_buffer_pool_instances inst, @@innodb_old_blocks_pct old_pct, @@innodb_old_blocks_time old_ms, @@innodb_page_cleaners cleaners, @@innodb_lru_scan_depth lru_scan, @@innodb_flush_neighbors neighbors');
  console.log(JSON.stringify(c));
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
