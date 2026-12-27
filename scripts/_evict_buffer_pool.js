// scripts/_evict_buffer_pool.js — 诊断脚本：人为把 InnoDB 缓冲池「冲」一遍，复现「成交路径的页被挤出」的现场
// 做法：2 条连接各每 100ms 提交一批 50 行 × 2KB 到一张临时表（约 2MB/s），持续 N 秒，结束即删表。
//       缓冲池只有 128MB，全库 51MB 本应常驻；这样灌进去几十 MB 后，成交要写的那些小表的页就被挤到 LRU 尾部换出。
//       与 2026-12-20 实测一致：冲过之后成交在「写账本行」一步每笔回盘随机读 1–4 页（10–110ms）。
// 配合：冲完立刻用 scripts/_probe_stall.js 发几笔看「物理读页」>0；再等 hot_cache 一轮后重测应为 0。
// 只写一张临时表，不动任何业务表、不扣费。
// 用法：node scripts/_evict_buffer_pool.js [秒数=25] [连接数=4] [每批行数=100] [最少灌入MB=0]   （默认约 4–8MB/s；要挤出版，灌入量须超过缓冲池的空闲部分，约 80MB 以上）
'use strict';
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = Number(process.argv[2] || 25), nConn = Number(process.argv[3] || 4), rowsPerBatch = Number(process.argv[4] || 100), minMB = Number(process.argv[5] || 0);   // minMB>0：没灌够就一直灌，最多 60 秒
setTimeout(() => { console.error('超过 90 秒未结束，强制退出（临时表可能残留：_probe_commit_load，可直接 DROP）'); process.exit(3); }, 90000);   // 总保险丝

(async () => {
  const cfg = { host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' };
  const c = await mysql.createConnection(cfg);
  const conns = [];
  let txns = 0;
  try {
    await c.query('CREATE TABLE IF NOT EXISTS _probe_commit_load (id BIGINT AUTO_INCREMENT PRIMARY KEY, payload VARBINARY(2048)) ENGINE=InnoDB');
    const payload = Buffer.alloc(2048, 65);
    for (let i = 0; i < nConn; i++) conns.push(await mysql.createConnection(cfg));
    const t0 = Date.now();
    await Promise.all(conns.map(async (lc) => {
      const rows = Array.from({ length: rowsPerBatch }, () => [payload]);
      while (Date.now() - t0 < secs * 1000 || (txns * rowsPerBatch * 2 / 1024) < minMB && Date.now() - t0 < 60000) { await lc.query('INSERT INTO _probe_commit_load (payload) VALUES ?', [rows]); txns++; await sleep(100); }
    }));
  } finally {
    for (const lc of conns) await lc.end().catch(() => {});
    await c.query('DROP TABLE IF EXISTS _probe_commit_load').catch((e) => console.error('删临时表失败:', e.message));
    await c.end().catch(() => {});
  }
  console.log(`已向临时表写入 ${txns} 批 × 约 ${Math.round(rowsPerBatch * 2)}KB（约 ${Math.round(txns * rowsPerBatch * 2 / 1024)} MB），临时表已删`);
  process.exit(0);
})().catch((e) => { console.error(e && e.message); process.exit(2); });
