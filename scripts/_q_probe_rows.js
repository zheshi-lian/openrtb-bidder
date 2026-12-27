// scripts/_q_probe_rows.js — 只读：hot_cache 空跑（应全部回滚）有没有在成交写表里留下行
'use strict';
const fs = require('fs'); const path = require('path'); const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const [[a]] = await db.query("SELECT COUNT(*) n FROM auction_claim WHERE akey LIKE 'hc|%'");
  const [[l]] = await db.query("SELECT COUNT(*) n FROM adv_ledger WHERE imp_id LIKE 'hc%' OR req_id LIKE 'hc%'");
  const [[w]] = await db.query("SELECT COUNT(*) n FROM bid_win_log WHERE imp_id LIKE 'hc%' OR req_id LIKE 'hc%'");
  console.log(`空跑残留行：auction_claim ${a.n}，adv_ledger ${l.n}，bid_win_log ${w.n}（应全为 0）`);
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
