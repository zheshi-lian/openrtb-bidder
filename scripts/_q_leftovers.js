// scripts/_q_leftovers.js — read-only: leftover probe rows in auction_claim (keys start with pc|, pcl|, pcd|)
'use strict';
const fs = require('fs'); const path = require('path'); const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) { const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }
(async () => {
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const [r] = await db.query("SELECT SUBSTRING_INDEX(akey,'|',1) p, COUNT(*) n, MIN(created_at) first, MAX(created_at) last FROM auction_claim WHERE akey LIKE 'pc|%' OR akey LIKE 'pcl|%' OR akey LIKE 'pcd|%' GROUP BY 1");
  console.log('探针残留行：' + (r.length ? r.map((x) => `${x.p}| ${x.n} 行（${x.first} ~ ${x.last}）`).join('；') : '无'));
  const [[t]] = await db.query('SELECT COUNT(*) n FROM auction_claim');
  console.log('auction_claim 现有行数 ' + t.n);
  const [[tt]] = await db.query("SELECT COUNT(*) n FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='_probe_commit_load'");
  console.log('临时表 _probe_commit_load：' + (tt.n ? '还在' : '已删'));
  await db.end();
})().catch((e) => { console.error(e && e.message); process.exit(1); });
