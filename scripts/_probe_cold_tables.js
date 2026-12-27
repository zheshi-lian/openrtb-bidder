// scripts/_probe_cold_tables.js — 只读：缓冲池被冲过、保活跑过一轮之后，全库还有哪些表不在内存里
// 做法：逐表 SELECT COUNT(*)（走主键的全表扫描，只读），对比扫描前后的「物理读页」计数，读盘 >0 的表就是冷的。
//       这个扫描本身会把它们读进来（顺带回温），所以只反映运行前一刻的状态。
// 用法：node scripts/_probe_cold_tables.js      （通常先用 scripts/_evict_buffer_pool.js 冲过缓冲池、再等一轮 hot_cache）
'use strict';
const fs = require('fs'); const path = require('path'); const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const hot = new Set(require('../hot_cache').DEFAULT_TABLES);
  const reads = async () => Number((await db.query("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_reads'"))[0][0].Value);
  const [tabs] = await db.query("SELECT TABLE_NAME t, TABLE_TYPE ty, ENGINE e, ROUND((DATA_LENGTH+INDEX_LENGTH)/1024) kb FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND ENGINE='InnoDB' ORDER BY DATA_LENGTH+INDEX_LENGTH");
  const r0 = await reads();
  const cold = [];
  for (const t of tabs) {
    if (!/^[A-Za-z0-9_]+$/.test(t.t)) continue;
    const a = await reads();
    try { await db.query({ sql: 'SELECT COUNT(*) n FROM `' + t.t + '`', timeout: 20000 }); } catch (e) { console.log('扫描失败', t.t, e.message); }
    const d = await reads() - a;
    if (d > 0) cold.push({ t: t.t, kb: t.kb, d, hot: hot.has(t.t) });
  }
  console.log(`全库 ${tabs.length} 张 InnoDB 表逐表扫描：共物理读页 ${await reads() - r0} 次；读盘的表 ${cold.length} 张`);
  for (const c of cold.sort((a, b) => b.d - a.d)) console.log(`  ${String(c.d).padStart(4)} 页  ${String(c.kb).padStart(6)}KB  ${c.hot ? '[成交清单内] ' : '               '}${c.t}`);
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
