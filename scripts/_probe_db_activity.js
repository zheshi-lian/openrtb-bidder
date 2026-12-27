// scripts/_probe_db_activity.js — 只读：采样一段时间内数据库的整体活动（每秒查询/写入/提交/落盘节奏），以及谁在写
// 用途：判断「成交偶尔卡一下」时数据库是不是正被别的连接大量写入或正在成批刷盘。
// 用法：node scripts/_probe_db_activity.js [秒数=20] [采样间隔毫秒=500]
'use strict';
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const root = path.resolve(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const secs = Number(process.argv[2] || 20), gap = Number(process.argv[3] || 500);
const KEYS = ['Queries', 'Com_select', 'Com_insert', 'Com_update', 'Com_delete', 'Com_commit', 'Questions', 'Innodb_data_writes', 'Innodb_data_fsyncs', 'Innodb_os_log_writes', 'Innodb_os_log_fsyncs', 'Innodb_buffer_pool_reads', 'Innodb_buffer_pool_read_requests', 'Innodb_rows_inserted', 'Innodb_rows_updated', 'Innodb_rows_deleted', 'Innodb_rows_read', 'Binlog_commits', 'Binlog_group_commits', 'Innodb_log_waits', 'Innodb_row_lock_waits', 'Innodb_buffer_pool_wait_free'];
const GAUGE = ['Threads_running', 'Innodb_buffer_pool_pages_free', 'Innodb_buffer_pool_pages_dirty'];
(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const [[cfg]] = await db.query('SELECT @@log_bin log_bin, @@sync_binlog sync_binlog, @@innodb_flush_log_at_trx_commit trx_commit, @@innodb_buffer_pool_size/1048576 bp_mb, @@innodb_io_capacity io_cap, @@innodb_max_dirty_pages_pct dirty_pct, @@innodb_redo_log_capacity/1048576 redo_mb, @@long_query_time lqt');
  console.log('配置：二进制日志=' + (cfg.log_bin ? '开' : '关') + '  sync_binlog=' + cfg.sync_binlog + '  trx_commit=' + cfg.trx_commit + '  缓冲池=' + cfg.bp_mb + 'MB  io_capacity=' + cfg.io_cap + '  脏页上限=' + cfg.dirty_pct + '%  重做日志=' + cfg.redo_mb + 'MB');
  const snap = async () => { const [rows] = await db.query('SHOW GLOBAL STATUS'); const o = { t: Date.now() }; for (const r of rows) if (KEYS.includes(r.Variable_name) || GAUGE.includes(r.Variable_name)) o[r.Variable_name] = Number(r.Value); return o; };
  const seen = new Map();
  const busy = async () => {
    const [rows] = await db.query("SELECT ID id, USER u, HOST h, DB db, COMMAND cmd, TIME t, STATE st, LEFT(INFO, 110) info FROM information_schema.PROCESSLIST WHERE COMMAND<>'Sleep' AND ID<>CONNECTION_ID()");
    for (const r of rows) { const k = (r.info || r.cmd + ' ' + (r.st || '')).replace(/\s+/g, ' ').trim(); const e = seen.get(k) || { n: 0, t: 0, u: r.u, h: String(r.h).replace(/:\d+$/, '') }; e.n++; e.t = Math.max(e.t, r.t); seen.set(k, e); }
    return rows.length;
  };
  const s0 = await snap();
  const rows = [];
  for (let t = 0; t < secs * 1000; t += gap) { await new Promise((r) => setTimeout(r, gap)); const s = await snap(); const n = await busy(); rows.push({ dt: s.t - s0.t, s, n }); }
  const last = rows[rows.length - 1].s;
  console.log(`\n${secs} 秒内合计（每秒）：` + KEYS.map((k) => `${k}=${((last[k] - s0[k]) / secs).toFixed(1)}`).join('  '));
  // 找写入最密的 1 秒窗口
  let worst = null;
  for (let i = 0; i < rows.length; i++) { const j = rows.findIndex((x) => x.dt - rows[i].dt >= 1000); if (j < 0) break; const w = (rows[j].s.Innodb_data_writes - rows[i].s.Innodb_data_writes) + 0; const fs = (rows[j].s.Innodb_data_fsyncs - rows[i].s.Innodb_data_fsyncs) + (rows[j].s.Innodb_os_log_fsyncs - rows[i].s.Innodb_os_log_fsyncs); const ph = (rows[j].s.Innodb_buffer_pool_reads - rows[i].s.Innodb_buffer_pool_reads); if (!worst || w + fs * 10 + ph * 10 > worst.score) worst = { score: w + fs * 10 + ph * 10, i, j, w, fs, ph }; }
  if (worst) console.log(`最忙的 1 秒：数据写 ${worst.w} 次、fsync ${worst.fs} 次、物理读页 ${worst.ph} 页（第 ${(rows[worst.i].dt / 1000).toFixed(1)} 秒起）`);
  console.log(`脏页数 最小 ${Math.min(...rows.map((r) => r.s.Innodb_buffer_pool_pages_dirty))} 最大 ${Math.max(...rows.map((r) => r.s.Innodb_buffer_pool_pages_dirty))}；空闲页 最小 ${Math.min(...rows.map((r) => r.s.Innodb_buffer_pool_pages_free))}；运行线程 最大 ${Math.max(...rows.map((r) => r.s.Threads_running))}`);
  console.log('\n采样期间非空闲的连接里出现过的语句（次数 / 最长已运行秒 / 账号@主机）：');
  for (const [k, e] of [...seen].sort((a, b) => b[1].n - a[1].n).slice(0, 12)) console.log(`  ${String(e.n).padStart(3)}次  最长${e.t}s  ${e.u}@${e.h}  ${k.slice(0, 100)}`);
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
