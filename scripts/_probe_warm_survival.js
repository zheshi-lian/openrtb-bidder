// scripts/_probe_warm_survival.js — 诊断脚本：回温之后，成交路径几张表的页在缓冲池里能「活」多久
// 做法：t0 把成交清单 8 张表的全部索引扫两遍（读进来 + 升到热区）；之后在递增的时间点各查一张表（只查它自己，
//       不碰别的），记这一张表此时还要从盘读多少页——要读，说明它在 t0 之后被挤出去了。
//       一张表只查一次，查过即回温，互不影响。读数为 0 = 还在内存里。
// 用法：node scripts/_probe_warm_survival.js      （全程约 5 分钟；只读；不成交不扣费）
'use strict';
const fs = require('fs'); const path = require('path'); const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const WIN = require('../hot_cache').WIN_TABLES;
const CHECK_AT = [20, 40, 60, 90, 120, 180, 240, 300];      // 秒，与 WIN 一一对应
(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const st = async () => { const [r] = await db.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Innodb_buffer_pool_read_requests','Innodb_buffer_pool_reads','Innodb_buffer_pool_pages_data','Innodb_buffer_pool_pages_free')"); return Object.fromEntries(r.map((x) => [x.Variable_name.replace('Innodb_buffer_pool_', ''), Number(x.Value)])); };
  const [ix] = await db.query('SELECT TABLE_NAME t, INDEX_NAME i FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (?) ORDER BY TABLE_NAME, SEQ_IN_INDEX', [WIN]);
  const indexes = {}; for (const r of ix) (indexes[r.t] = indexes[r.t] || []).push(r.i);
  const scan = async (t) => { for (const i of indexes[t]) await db.query({ sql: 'SELECT COUNT(*) n FROM `' + t + '` FORCE INDEX (`' + i + '`)', timeout: 20000 }); };
  const t0 = Date.now();
  for (const t of WIN) await scan(t);
  await sleep(1200);
  for (const t of WIN) await scan(t);
  const a = await st();
  console.log('t0 已回温 8 张表；缓冲池现有数据页 ' + a.pages_data + '，空闲 ' + a.pages_free + '。之后每个时间点只查一张表：');
  for (let k = 0; k < WIN.length; k++) {
    const wait = t0 + CHECK_AT[k] * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    const s = a.read_requests ? 0 : 0;
    const b0 = await st();
    await scan(WIN[k]);
    const b1 = await st();
    console.log(`  +${String(CHECK_AT[k]).padStart(3)} 秒  ${WIN[k].padEnd(16)} 从盘读回 ${String(b1.reads - b0.reads).padStart(4)} 页（该表共访问约 ${b1.read_requests - b0.read_requests} 页）   [此刻数据页 ${b1.pages_data} 空闲 ${b1.pages_free}]`);
  }
  const z = await st();
  console.log(`期间后台压力：页访问约 ${((z.read_requests - a.read_requests) / ((Date.now() - t0) / 1000)).toFixed(0)} 次/秒`);
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
