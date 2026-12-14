// scripts/_probe_status_delta.js — 诊断脚本：发 N 笔成交，对比前后数据库全局状态计数，看成交都触发了什么
// 回答：成交有没有引起物理读（缓存不命中）？有没有因为缓存池满而等刷盘？有没有行锁等待？每次落盘多少次？
// 用法：node scripts/_probe_status_delta.js [笔数=20] [间隔毫秒=4000]   （真实成交扣费，约 ¥0.008/笔）
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const winRequest = require('./_probe_win_e2e_lib.js');
const KEYS = ['Innodb_buffer_pool_reads', 'Innodb_buffer_pool_read_requests', 'Innodb_buffer_pool_wait_free', 'Innodb_buffer_pool_pages_free', 'Innodb_buffer_pool_pages_dirty', 'Innodb_buffer_pool_pages_total',
  'Innodb_data_reads', 'Innodb_data_writes', 'Innodb_data_fsyncs', 'Innodb_os_log_writes', 'Innodb_os_log_fsyncs', 'Innodb_log_waits', 'Innodb_log_write_requests',
  'Innodb_row_lock_waits', 'Innodb_row_lock_time', 'Innodb_rows_inserted', 'Innodb_rows_updated', 'Innodb_rows_read', 'Innodb_rows_deleted',
  'Com_commit', 'Com_rollback', 'Com_select', 'Com_insert', 'Com_update', 'Queries', 'Threads_running', 'Innodb_deadlocks', 'Table_locks_waited', 'Slow_queries', 'Innodb_page_pages_created'];
(async () => {
  const c = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'zhuque' });
  const snap = async () => { const [r] = await c.query("SHOW GLOBAL STATUS WHERE Variable_name IN (" + KEYS.map(() => '?').join(',') + ')', KEYS); return Object.fromEntries(r.map((x) => [x.Variable_name, Number(x.Value)])); };
  const [[bp]] = await c.query("SELECT @@innodb_buffer_pool_size pool, @@innodb_buffer_pool_chunk_size chunk, @@innodb_redo_log_capacity redo, @@innodb_max_dirty_pages_pct dirty_pct, @@innodb_page_size page");
  console.log(`缓存池 ${bp.pool / 1048576} MB（${bp.pool / bp.page} 页）| 重做日志容量 ${bp.redo / 1048576} MB | 脏页上限 ${bp.dirty_pct}%`);
  const a = await snap();
  await new Promise((r) => setTimeout(r, 3000));
  const a2 = await snap();       // 先量 3 秒「什么都不做」时的背景写入量，后面的差值要扣掉它
  const n = Number(process.argv[2] || 20), gap = Number(process.argv[3] || 4000);
  const secs = 3 + n * gap / 1000;
  const rs = [];
  for (let i = 0; i < n; i++) { if (i) await new Promise((r) => setTimeout(r, gap)); rs.push(await winRequest('sd')); }
  await new Promise((r) => setTimeout(r, 1500));
  const b = await snap();
  const fills = rs.filter((x) => x.seats > 0).map((x) => x.ms).sort((x, y) => x - y);
  console.log(`成交 ${fills.length}/${n}：中位 ${fills[Math.floor((fills.length - 1) / 2)].toFixed(1)} 最大 ${fills[fills.length - 1].toFixed(1)} ms；期间约 ${secs.toFixed(0)} 秒`);
  console.log('\n计数项                              空闲3秒的背景量   成交期间总量   扣背景后/笔');
  for (const k of KEYS) {
    const bg = a2[k] - a[k], tot = b[k] - a2[k];
    const perBg = bg / 3 * secs;
    const net = tot - perBg;
    console.log(`${k.padEnd(34)} ${String(bg).padStart(12)} ${String(tot).padStart(14)} ${(net / Math.max(1, fills.length)).toFixed(2).padStart(12)}`);
  }
  await c.end();
})().catch((e) => { console.error(e && e.message); process.exit(2); });
