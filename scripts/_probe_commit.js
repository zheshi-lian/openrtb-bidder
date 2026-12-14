// scripts/_probe_commit.js — 直测数据库：小事务的「提交 / 写语句 / 读语句」各自耗时（不经应用服务）
// 每轮：读一行 → 开事务 → INSERT 一行 → COMMIT → DELETE 那一行（自动提交）。只碰 auction_claim 里一条临时行，结束无残留。
// 用途：判断成交路径上的等待是在「提交落盘」，还是在读写语句本身（例如缓存冷、盘被占）。
// 用法：node scripts/_probe_commit.js [轮数=40] [间隔毫秒=1000]
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const N = Number(process.argv[2] || 40), gap = Number(process.argv[3] || 1000);
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return `中位 ${q(0.5).toFixed(2)}  P90 ${q(0.9).toFixed(1)}  最大 ${q(1).toFixed(1)} ms；≥8ms ${a.filter((x) => x >= 8).length}/${a.length}`; };
(async () => {
  const c = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'zhuque' });
  const [[v]] = await c.query('SELECT @@innodb_flush_log_at_trx_commit a, @@sync_binlog b');
  console.log(`数据库当前设置：innodb_flush_log_at_trx_commit=${v.a}  sync_binlog=${v.b}`);
  const R = [], W = [], C = [], D = [];
  for (let i = 0; i < N; i++) {
    if (i) await new Promise((r) => setTimeout(r, gap));
    const key = 'probe|commit|' + Date.now().toString(36) + i;
    let t = now(); await c.query('SELECT id,advertiser,budget_micros FROM adv_campaign WHERE id=238'); const r = now() - t;
    await c.beginTransaction();
    t = now(); await c.query('INSERT INTO auction_claim (akey,publisher,req_id,imp_id,campaign_id) VALUES (?,?,?,?,0)', [key, '', key, '']); const w = now() - t;
    t = now(); await c.commit(); const cm = now() - t;
    t = now(); await c.query('DELETE FROM auction_claim WHERE akey=?', [key]); const d = now() - t;
    R.push(r); W.push(w); C.push(cm); D.push(d);
    console.log(`#${String(i + 1).padStart(2)} 读 ${r.toFixed(1).padStart(6)}  写 ${w.toFixed(1).padStart(6)}  提交 ${cm.toFixed(1).padStart(6)}  删除(自动提交) ${d.toFixed(1).padStart(6)} ms`);
  }
  console.log(`\n读语句   ${stat(R)}\n写语句   ${stat(W)}\n提交     ${stat(C)}\n删除+提交 ${stat(D)}`);
  await c.end();
})().catch((e) => { console.error(e && e.message); process.exit(2); });
