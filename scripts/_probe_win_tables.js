// scripts/_probe_win_tables.js — 诊断脚本：成交请求除了那 8 张被写的表，还读哪些表（对照实验）
// 两组，流程相同：把缓冲池冲一遍 → 只回温成交清单 8 张表 → 【实验组】发 3 笔成交 /【对照组】干等同样长时间
//   → 逐表做主键扫描，记「不用读盘」（=刚被碰过）的表。实验组有、对照组没有的表 ≈ 成交请求读过的表。
// 成本：实验组 3 笔成交 + 1 笔反作弊预检（星座账户约 ¥0.03）。全程约 3 分钟。
// 用法：node scripts/_probe_win_tables.js
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const mysql = require('mysql2/promise');
const lib = require('./_probe_win_e2e_lib.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const IDENT = /^[A-Za-z0-9_]+$/;
(async () => {
  const env = {};
  for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const reads = async () => Number((await db.query("SHOW GLOBAL STATUS LIKE 'Innodb_buffer_pool_reads'"))[0][0].Value);
  const [tabs] = await db.query("SELECT TABLE_NAME t FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_TYPE='BASE TABLE' AND ENGINE='InnoDB' ORDER BY DATA_LENGTH+INDEX_LENGTH");
  const warmSet = async () => { const warm = new Set(); for (const { t } of tabs) { if (!IDENT.test(t)) continue; const a = await reads(); await db.query({ sql: 'SELECT COUNT(*) n FROM `' + t + '`', timeout: 20000 }); if (await reads() - a === 0) warm.add(t); } return warm; };
  const run = async (withWins) => {
    const o = spawnSync(process.execPath, [path.join(__dirname, '_evict_buffer_pool.js'), '25', '4', '100', '110'], { encoding: 'utf8', timeout: 120000 });
    if (o.status !== 0) throw new Error('冲缓冲池失败: ' + (o.stderr || o.stdout));
    const w = spawnSync(process.execPath, [path.join(__dirname, '..', 'hot_cache.js')], { encoding: 'utf8', timeout: 120000, env: Object.assign({}, process.env, { HOT_CACHE_TABLES: require('../hot_cache').WIN_TABLES.join(',') }) });
    if (w.status !== 0) throw new Error('回温失败: ' + (w.stderr || w.stdout));
    const t0 = Date.now();
    let wins = 0;
    if (withWins) {
      await lib.waitUnblocked();
      for (let i = 0; i < 3; i++) { await sleep(4000); const r = await lib.winRequest('wt' + i); if (r.seats > 0) wins++; }
    } else await sleep(4000 * 3 + 400);
    const warm = await warmSet();
    return { warm, secs: Math.round((Date.now() - t0) / 1000), wins };
  };
  console.log('对照组：冲缓冲池 → 回温 8 张表 → 干等…');
  const B = await run(false);
  console.log(`对照组结束：不用读盘的表 ${B.warm.size} 张（用时 ${B.secs} 秒）`);
  console.log('实验组：冲缓冲池 → 回温 8 张表 → 发 3 笔成交…');
  const W = await run(true);
  console.log(`实验组结束：成交 ${W.wins}/3；不用读盘的表 ${W.warm.size} 张（用时 ${W.secs} 秒）`);
  const only = [...W.warm].filter((t) => !B.warm.has(t));
  console.log(`\n成交请求碰过、而后台任务没碰的表 ${only.length} 张：\n  ` + only.join('  '));
  console.log(`\n后台任务在这 ${B.secs} 秒里自己就会碰的表 ${B.warm.size} 张（成交清单内：${[...B.warm].filter((t) => require('../hot_cache').WIN_TABLES.includes(t)).join(', ') || '无'}）`);
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
