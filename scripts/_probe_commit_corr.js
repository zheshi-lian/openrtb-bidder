// scripts/_probe_commit_corr.js — 诊断脚本：空闲时每一次「卡住的提交」，同一时刻数据库在做什么、是不是周期性的
// 做法：与 scripts/_probe_commit_under_load.js 的 A 段相同的小事务（写一行 + 提交 + 删除），但每笔前后读一次全局状态取差值，
//       并记下每次卡顿发生的时刻（看是否按固定节拍出现）。
// 写入的是 auction_claim 的一行测试数据，当场删除；不动余额、不扣费。
// 用法：node scripts/_probe_commit_corr.js [秒数=60] [间隔毫秒=250] [卡顿阈值毫秒=8]
'use strict';
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const secs = Number(process.argv[2] || 60), gap = Number(process.argv[3] || 250), TH = Number(process.argv[4] || 8);
const KEYS = { Innodb_buffer_pool_reads: '物理读页', Innodb_data_writes: '数据写', Innodb_data_fsyncs: '数据fsync', Innodb_os_log_fsyncs: '日志fsync', Innodb_os_log_written: '日志写入字节', Innodb_rows_inserted: '插入行', Queries: '查询数', Threads_running: '运行线程', Innodb_buffer_pool_pages_dirty: '脏页' };
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const snap = async () => { const t = now(); const [rows] = await db.query('SHOW GLOBAL STATUS'); const o = { at: t }; for (const r of rows) if (KEYS[r.Variable_name]) o[r.Variable_name] = Number(r.Value); o.took = now() - t; return o; };
  const rows = [];
  const t0 = Date.now();
  while (Date.now() - t0 < secs * 1000) {
    const s0 = await snap();
    let t = now();
    await db.beginTransaction();
    await db.query('INSERT INTO auction_claim (akey,publisher,req_id,imp_id,campaign_id) VALUES (?,?,?,?,0)', ['pc|' + Date.now().toString(36) + '|' + Math.random().toString(36).slice(2, 6), '', '', '']);
    const w = now() - t;
    t = now(); await db.commit(); const cm = now() - t;
    t = now(); await db.query('DELETE FROM auction_claim WHERE akey LIKE ?', ['pc|%']); const d = now() - t;
    const s1 = await snap();
    const dlt = {}; for (const k of Object.keys(KEYS)) dlt[k] = s1[k] - s0[k];
    rows.push({ ts: s0.at, cm, w, d, dlt, snapTook: s0.took });
    await sleep(gap);
  }
  const cms = rows.map((r) => r.cm).sort((x, y) => x - y);
  const q = (p) => cms[Math.min(cms.length - 1, Math.floor(cms.length * p))];
  console.log(`${rows.length} 次提交：中位 ${q(0.5).toFixed(2)}  P90 ${q(0.9).toFixed(1)}  P99 ${q(0.99).toFixed(1)}  最大 ${q(1).toFixed(1)} ms；≥${TH}ms ${cms.filter((x) => x >= TH).length} 次`);
  console.log('（每次提交 = 显式事务里的提交；随后的删除是自动提交，也各算一次提交，不单独计时）');
  const slow = rows.filter((r) => r.cm >= TH || r.w >= TH || r.d >= TH);
  console.log(`\n卡顿明细（写语句/提交/删除 任一 ≥${TH}ms），共 ${slow.length} 次：时刻 = 开跑后的秒数`);
  const base = rows[0].ts;
  for (const r of slow) {
    const parts = Object.entries(KEYS).filter(([k]) => !['Threads_running', 'Innodb_buffer_pool_pages_dirty'].includes(k)).map(([k, n]) => r.dlt[k] ? `${n}+${r.dlt[k]}` : '').filter(Boolean).join(' ');
    console.log(`  +${((r.ts - base) / 1000).toFixed(2).padStart(6)}s  写 ${r.w.toFixed(1).padStart(6)}  提交 ${r.cm.toFixed(1).padStart(7)}  删 ${r.d.toFixed(1).padStart(6)} ms   | ${parts}  | 运行线程 ${r.dlt.Threads_running} 脏页 ${r.dlt.Innodb_buffer_pool_pages_dirty}`);
  }
  const gaps = []; for (let i = 1; i < slow.length; i++) gaps.push(slow[i].ts - slow[i - 1].ts);
  console.log(`\n相邻两次卡顿的间隔（秒）：${gaps.map((x) => (x / 1000).toFixed(1)).join(' ')}`);
  const fast = rows.filter((r) => r.cm < 2 && r.w < 2 && r.d < 2);
  const avg = (arr, k) => arr.length ? (arr.reduce((t, r) => t + r.dlt[k], 0) / arr.length).toFixed(2) : '-';
  for (const k of ['Innodb_buffer_pool_reads', 'Innodb_data_writes', 'Innodb_data_fsyncs', 'Innodb_os_log_fsyncs', 'Queries']) console.log(`  ${KEYS[k]}：卡顿窗口平均 ${avg(slow, k)}  顺畅窗口平均 ${avg(fast, k)}`);
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
