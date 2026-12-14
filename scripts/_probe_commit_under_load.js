// scripts/_probe_commit_under_load.js — 诊断脚本：在三种条件下直测数据库「提交延迟」，判断剩余卡顿是盘慢还是数据库内部排队
//   A 无负载（15 秒） → B 磁盘被别的程序占着：往 D 盘一个临时文件持续写并 fsync（20 秒） → C 数据库被别的连接大量写入（20 秒）
// 全程每 250ms 做一次小事务（INSERT 一行 + COMMIT + 删除），记提交耗时。
// B 只写 logs/ 下一个临时文件（结束即删）；C 用一张临时表 _probe_commit_load（结束即删）。
// 用法：node scripts/_probe_commit_under_load.js
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const mysql = require('mysql2/promise');
const cfg = { host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME || 'zhuque' };
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return `中位 ${q(0.5).toFixed(2)}  P90 ${q(0.9).toFixed(1)}  最大 ${q(1).toFixed(1)} ms；≥8ms ${a.filter((x) => x >= 8).length}/${a.length}`; };

(async () => {
  const c = await mysql.createConnection(cfg);
  const res = { A: { c: [], w: [] }, B: { c: [], w: [] }, C: { c: [], w: [] } };
  const stop = { B: false, C: false };
  // B：磁盘负载（与数据库同一块物理盘 D:），约 4MB/s，每 1MB fsync 一次
  const file = path.join(root, 'logs', '.commit_probe_diskload');
  const fd = fs.openSync(file, 'w');
  const buf = Buffer.alloc(1024 * 1024, 120);
  let diskMB = 0;
  const diskLoad = (async () => {
    while (!stop.B) {
      try { fs.writeSync(fd, buf); fs.fsyncSync(fd); diskMB++; } catch (e) { console.error('磁盘负载写入失败', e.message); break; }
      await sleep(200);
    }
  })();
  // C：数据库负载，2 条连接，每 100ms 各提交一批 50 行 × 2KB（约 2MB/s），与别的会话写库同一种压力
  const loadConns = [];
  let loadTxns = 0;
  const dbLoad = (async () => {
    await c.query('CREATE TABLE IF NOT EXISTS _probe_commit_load (id BIGINT AUTO_INCREMENT PRIMARY KEY, payload VARBINARY(2048)) ENGINE=InnoDB');
    const payload = Buffer.alloc(2048, 65);
    for (let i = 0; i < 2; i++) loadConns.push(await mysql.createConnection(cfg));
    await Promise.all(loadConns.map(async (lc) => {
      const rows = Array.from({ length: 50 }, () => [payload]);
      while (!stop.C) { try { await lc.query('INSERT INTO _probe_commit_load (payload) VALUES ?', [rows]); loadTxns++; } catch (e) { console.error('数据库负载失败', e.message); break; } await sleep(100); }
    }));
  })();
  const phase = async (name, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const key = 'pcl|' + Date.now().toString(36) + '|' + Math.random().toString(36).slice(2, 6);
      let t = now();
      await c.beginTransaction();
      await c.query('INSERT INTO auction_claim (akey,publisher,req_id,imp_id,campaign_id) VALUES (?,?,?,?,0)', [key, '', key, '']);
      const w = now() - t;
      t = now(); await c.commit(); const cm = now() - t;
      await c.query('DELETE FROM auction_claim WHERE akey=?', [key]);
      res[name].w.push(w); res[name].c.push(cm);
      await sleep(250);
    }
    console.log(`${name}  写语句 ${stat(res[name].w)}\n   提交   ${stat(res[name].c)}`);
  };
  const [[v]] = await c.query('SELECT @@innodb_flush_log_at_trx_commit a, @@sync_binlog b, @@innodb_flush_method f');
  console.log(`数据库设置：innodb_flush_log_at_trx_commit=${v.a} sync_binlog=${v.b} innodb_flush_method=${v.f}`);
  console.log('A 无负载（15 秒）'); await phase('A', 15000);
  console.log('B 磁盘被别的程序占着（20 秒，往 D 盘持续写并 fsync）'); diskLoad; await phase('B', 20000); stop.B = true; await diskLoad;
  console.log(`   （磁盘负载共写入 ${diskMB}MB）`);
  console.log('C 数据库被别的连接大量写入（20 秒）'); await sleep(300); dbLoad; await phase('C', 20000); stop.C = true; await dbLoad;
  console.log(`   （数据库负载共提交 ${loadTxns} 批 × 约 100KB）`);
  for (const lc of loadConns) await lc.end();
  await c.query('DROP TABLE IF EXISTS _probe_commit_load');
  fs.closeSync(fd); try { fs.unlinkSync(file); } catch (e) {}
  await c.end();
})().catch((e) => { console.error(e && e.message); process.exit(2); });
