// scripts/_probe_stall.js — 诊断脚本：把每一笔成交请求「卡在哪一步」与「同一时刻数据库在做什么」对齐
// 前提：SSP_TIMING=3 已开（分段明细写在 logs/ssp_trace.log，这里按请求号取回每笔的各段耗时）。
// 每笔请求前后各读一次 MySQL 全局状态（只读），取差值：物理读页（缓冲池没命中、从盘读）/ 数据文件 fsync /
// 重做日志 fsync / 数据写次数 / 行锁等待，外加运行中的线程数、缓冲池空闲页与脏页数；
// 并复用 scripts/_probe_faults_sampler.ps1 取服务进程与 mysqld 在请求期间用掉的 CPU 时间。
// 读法：卡住的那一步若是「写语句/提交」，而同一时刻 物理读页>0 → 在等盘读索引页；日志 fsync 或数据 fsync 有增量
//       → 在等别人的落盘；两者都没有 → 数据库内部别的原因（行锁、日志缓冲等），看行锁等待与线程数。
// 会真实成交（星座账户每笔约 ¥0.008）；被反作弊限流的请求不计入。
// 用法：node scripts/_probe_stall.js [笔数=16] [间隔毫秒=4000]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const mysql = require('mysql2/promise');
const lib = require('./_probe_win_e2e_lib.js');
const root = path.resolve(__dirname, '..');
const env = lib.env || {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
  if (m && env[m[1]] === undefined) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
}
const U32 = 4294967296;
const d32 = (b, a) => ((b - a) % U32 + U32) % U32;
const COUNT = { Innodb_buffer_pool_reads: '物理读页', Innodb_buffer_pool_read_ahead: '预读页', Innodb_data_fsyncs: '数据fsync', Innodb_os_log_fsyncs: '日志fsync', Innodb_data_writes: '数据写', Innodb_row_lock_waits: '行锁等待', Innodb_log_waits: '日志等待', Innodb_buffer_pool_wait_free: '等空闲页' };
const GAUGE = { Threads_running: '运行线程', Innodb_buffer_pool_pages_free: '空闲页', Innodb_buffer_pool_pages_dirty: '脏页', Innodb_row_lock_current_waits: '当前行锁等待' };

async function status(db) {
  const [rows] = await db.query('SHOW GLOBAL STATUS');
  const o = {};
  for (const r of rows) if (COUNT[r.Variable_name] || GAUGE[r.Variable_name]) o[r.Variable_name] = Number(r.Value);
  return o;
}
async function traceOf(prefix) {
  const lines = fs.readFileSync(path.join(root, 'logs', 'ssp_trace.log'), 'utf8').split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) { if (lines[i].includes('"' + prefix)) { try { return JSON.parse(lines[i]); } catch (e) { return null; } } }
  return null;
}

(async () => {
  const rounds = Number(process.argv[2] || 16), gapMs = Number(process.argv[3] || 4000);
  const ps = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, '_probe_faults_sampler.ps1')]);
  const samples = [];
  ps.stdout.on('data', (d) => { for (const l of d.toString('utf8').split(/\r?\n/)) {
    const p = l.split(','); if (l.startsWith('#')) console.log(l);
    if (p.length >= 10 && /^\d+$/.test(p[0])) samples.push({ ts: +p[0], availMB: +p[1], svcFaults: +p[2], svcWS: +p[3], dbFaults: +p[4], dbWS: +p[5], svcK: +p[6], svcU: +p[7], dbK: +p[8], dbU: +p[9] });
  } });
  ps.stderr.on('data', (d) => process.stderr.write('[sampler] ' + d));
  const t0 = Date.now();
  while (samples.length < 8 && Date.now() - t0 < 40000) await lib.sleep(100);
  if (samples.length < 8) { console.log('采样器没起来，无法对照'); ps.kill(); process.exit(2); }
  const db = await mysql.createConnection({ host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME || 'zhuque' });
  const [[bp]] = await db.query('SELECT ROUND(@@innodb_buffer_pool_size/1048576) mb, @@innodb_buffer_pool_size/@@innodb_page_size pages');
  const [tabs] = await db.query("SELECT table_name t, ROUND((data_length+index_length)/1048576,1) mb, table_rows r FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name IN ('adv_ledger','auction_claim','bid_win_log','daily_spend','adv_balance','adv_campaign','adv_balance_log','bid_bid_log','net_bid_request') ORDER BY data_length+index_length DESC");
  console.log(`缓冲池 ${bp.mb} MB（${bp.pages} 页）；成交路径相关的表：` + tabs.map((t) => `${t.t} ${t.mb}MB/约${t.r}行`).join('，'));
  await lib.waitUnblocked();
  const out = [];
  for (let i = 0; i < rounds; i++) {
    if (i) await lib.sleep(gapMs);
    const s0 = await status(db);
    const s = Date.now();
    const r = await lib.winRequest('st' + i);
    const e = Date.now();
    const s1 = await status(db);
    await lib.sleep(200);
    const a = samples.filter((x) => x.ts <= s).pop() || samples[0];
    const b = samples.find((x) => x.ts >= e) || samples[samples.length - 1];
    const tr = await traceOf('tr-st' + i + '-');
    const d = {}; for (const k of Object.keys(COUNT)) d[k] = s1[k] - s0[k];
    const o = { ms: r.ms, seats: r.seats, blocked: r.blocked, d, g: s1, svcCpu: ((b.svcK - a.svcK) + (b.svcU - a.svcU)) / 10000, dbCpu: ((b.dbK - a.dbK) + (b.dbU - a.dbU)) / 10000, tr };
    out.push(o);
    const big = tr ? Object.entries(tr.ph).filter(([k, v]) => v >= 4).map(([k, v]) => `${k}=${v}`).join(' ') : '（没取到分段明细）';
    console.log(`#${String(i + 1).padStart(2)} ${r.ms.toFixed(1).padStart(6)}ms 席位=${r.seats}${r.blocked ? '（反作弊限流，不计入）' : ''} 事件循环延迟=${tr ? tr.loop : '-'}  卡段[ ${big} ]  ` +
      Object.keys(COUNT).map((k) => `${COUNT[k]}${d[k] ? '+' + d[k] : '0'}`).join(' ') + '  ' +
      Object.keys(GAUGE).map((k) => `${GAUGE[k]}${s1[k]}`).join(' ') + `  服务进程CPU ${o.svcCpu.toFixed(1)}ms  mysqld CPU ${o.dbCpu.toFixed(1)}ms`);
  }
  ps.kill(); await db.end();
  const ok = out.filter((o) => o.seats > 0);
  const avg = (arr, pick) => arr.length ? (arr.reduce((t, o) => t + pick(o), 0) / arr.length).toFixed(1) : '-';
  const slow = ok.filter((o) => o.ms > 100), fast = ok.filter((o) => o.ms <= 100);
  console.log(`\n成交 ${ok.length}/${rounds}：≤100ms 的占 ${(100 * fast.length / ok.length).toFixed(0)}%`);
  for (const [name, arr] of [['慢笔(>100ms) ' + slow.length, slow], ['快笔(≤100ms) ' + fast.length, fast]]) {
    console.log(`${name}：平均 ` + Object.keys(COUNT).map((k) => `${COUNT[k]} ${avg(arr, (o) => o.d[k])}`).join('、') + `；服务进程CPU ${avg(arr, (o) => o.svcCpu)}ms  mysqld CPU ${avg(arr, (o) => o.dbCpu)}ms`);
  }
  process.exit(0);
})().catch((e) => { console.error(e && e.message); process.exit(1); });
