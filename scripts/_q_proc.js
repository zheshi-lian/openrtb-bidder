// scripts/_q_proc.js — 只读：数据库当前连接概况（应用账号能看到的线程），重点是有没有长时间运行的查询
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
(async () => {
  const conn = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'zhuque' });
  const [rows] = await conn.query('SELECT ID id, USER u, HOST h, DB db, COMMAND cmd, TIME t, STATE st, LEFT(INFO, 90) info FROM information_schema.PROCESSLIST');
  const busy = rows.filter((r) => r.cmd !== 'Sleep' && r.cmd !== 'Daemon');
  console.log(`可见线程 ${rows.length} 个；非空闲 ${busy.length} 个；运行 ≥3 秒的查询 ${busy.filter((r) => r.t >= 3).length} 个`);
  for (const r of busy) console.log(`  id=${r.id} ${r.cmd} ${r.t}s ${r.st || ''} | ${(r.info || '').replace(/\s+/g, ' ')}`);
  const [[v]] = await conn.query("SELECT @@innodb_flush_log_at_trx_commit a, @@sync_binlog b, @@version v");
  console.log(`当前生效：innodb_flush_log_at_trx_commit=${v.a}  sync_binlog=${v.b}  (版本 ${v.v})`);
  await conn.end();
})().catch((e) => { console.error(e && e.message); process.exit(2); });
