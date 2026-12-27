// scripts/_probe_commit_devbusy.js — 诊断脚本：数据库「提交」到底碰不碰硬盘
// A 无负载（12 秒） → B 同一块盘被独立进程用「随机写 + 强制落盘」持续占住（15 秒） → A2 无负载（10 秒）。
// 全程每 250ms 做一次小事务（写一行 + 提交 + 删除），记提交耗时。
// 读法：若 B 段的提交明显变慢（跟着盘的忙闲走），说明每次提交都要等盘——哪怕已设「每秒才落盘」；
//       若 B 段不变，说明提交只在内存里完成，卡顿另有来源。
// 结构：占盘的是另一个进程（--child），它自带截止时间、到点自己退出；本进程只计时，并有 90 秒总保险丝。
//       （2026-12-20 的第一版把占盘循环放在同一个事件循环里，同步写盘把收尾代码饿死，空转冲击硬盘，故改成这样。）
// 临时文件写在 logs/ 下（结束即删）；临时行写进 auction_claim（当场删除）。不动余额、不扣费。
// 用法：node scripts/_probe_commit_devbusy.js
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const SIZE = 32 * 1024 * 1024;
const file = path.join(__dirname, '..', 'logs', '.commit_probe_devbusy');

if (process.argv[2] === '--child') {
  // 占盘子进程：同步循环没关系（它没有别的事要做），到点自行退出
  const secs = Number(process.argv[3]) || 15;
  const fd = fs.openSync(file, 'r+');
  const buf = Buffer.alloc(4096, 90);
  const end = Date.now() + secs * 1000;
  let n = 0;
  while (Date.now() < end) { fs.writeSync(fd, buf, 0, 4096, Math.floor(Math.random() * (SIZE / 4096 - 1)) * 4096); fs.fsyncSync(fd); n++; }
  fs.closeSync(fd);
  console.log(String(n));
  process.exit(0);
}

const mysql = require('mysql2/promise');
const env = {};
for (const line of fs.readFileSync(path.join(__dirname, '..', '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return `中位 ${q(0.5).toFixed(2)}  P90 ${q(0.9).toFixed(1)}  最大 ${q(1).toFixed(1)} ms；≥8ms ${a.filter((x) => x >= 8).length}/${a.length}`; };
let child = null;
const cleanup = () => { if (child && child.exitCode === null) { try { child.kill(); } catch (e) {} } try { fs.unlinkSync(file); } catch (e) {} };
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(130));
setTimeout(() => { console.error('超过 90 秒未结束，强制退出'); process.exit(3); }, 90000);   // 总保险丝

(async () => {
  const c = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  fs.closeSync(fs.openSync(file, 'w')); fs.truncateSync(file, SIZE);
  const res = { A: { c: [], w: [] }, B: { c: [], w: [] }, A2: { c: [], w: [] } };
  const phase = async (name, ms) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const key = 'pcd|' + Date.now().toString(36) + '|' + Math.random().toString(36).slice(2, 6);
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
  console.log('A 无负载（12 秒）'); await phase('A', 12000);
  console.log('B 同一块盘被独立进程「随机写+强制落盘」占住（15 秒）');
  let childOut = '';
  child = spawn(process.execPath, [__filename, '--child', '15'], { stdio: ['ignore', 'pipe', 'inherit'] });
  child.stdout.on('data', (d) => { childOut += d.toString(); });
  const childDone = new Promise((r) => child.on('exit', (code) => r(code)));
  await sleep(300);
  await phase('B', 15000);
  const code = await Promise.race([childDone, sleep(12000).then(() => 'timeout')]);
  if (code === 'timeout') { console.log('   （占盘子进程到点没退出，已强制结束）'); }
  console.log(`   （占盘负载共 ${childOut.trim() || '?'} 次写+落盘，子进程退出码 ${code}）`);
  console.log('A2 无负载（10 秒）'); await phase('A2', 10000);
  await c.end();
  cleanup();
  process.exit(0);
})().catch((e) => { console.error(e && e.message); process.exit(2); });
