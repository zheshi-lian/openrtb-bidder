// scripts/_mysql_relax_commit.js — 一次性：把 D:\mysql\my.ini 的落盘设置改为「提交不再等物理落盘」
// 按字节替换目标行并在其后插入说明与 sync_binlog，文件其余内容（编码/换行/中文名）一个字节不动；改前先备份。
// 用法：node scripts/_mysql_relax_commit.js          （改完需重启 Windows 服务 MySQL267 才生效）
//       node scripts/_mysql_relax_commit.js --revert （从备份还原）
'use strict';
const fs = require('fs');
const FILE = 'D:\\mysql\\my.ini';
const BAK = FILE + '.bak-20261214-trx-commit';
const md5 = (b) => require('crypto').createHash('md5').update(b).digest('hex');

if (process.argv[2] === '--revert') {
  if (!fs.existsSync(BAK)) { console.log('没有备份文件，无法还原'); process.exit(1); }
  const bak = fs.readFileSync(BAK), cur = fs.readFileSync(FILE);
  fs.copyFileSync(FILE, FILE + '.before-revert');
  fs.writeFileSync(FILE, bak);
  console.log(`已还原：${cur.length} 字节 → ${bak.length} 字节，md5 ${md5(cur)} → ${md5(bak)}（重启 MySQL267 后生效）`);
  process.exit(0);
}

const buf = fs.readFileSync(FILE);
const OLD = Buffer.from('innodb_flush_log_at_trx_commit=1\r\n', 'ascii');
const idx = buf.indexOf(OLD);
if (idx < 0) { console.log('没找到「innodb_flush_log_at_trx_commit=1」这一行（可能已改过），未改动'); process.exit(1); }
if (buf.indexOf(Buffer.from('sync_binlog')) >= 0) { console.log('文件里已经有 sync_binlog 设置，未改动（需要人工确认）'); process.exit(1); }
// 必须在 [mysqld] 段内，且其后没有别的段标题
const head = buf.subarray(0, idx).toString('latin1');
const lastSec = head.lastIndexOf('\n[');
if (!/^\[mysqld\]/m.test(head.slice(lastSec + 1)) ) { console.log('目标行不在 [mysqld] 段内，未改动'); process.exit(1); }
if (!fs.existsSync(BAK)) fs.copyFileSync(FILE, BAK);
const INS = Buffer.from([
  'innodb_flush_log_at_trx_commit=2',
  '# 2026-12-14 win-path latency (the data dir is on a USB HDD): a commit used to wait for two physical',
  '# flushes (this option = 1 plus sync_binlog = 1) and stalled 15-200 ms. Now the redo log is still written',
  '# at every commit but flushed to disk about once per second. Cost: an OS crash or power loss may lose',
  '# about the last second of commits. To restore full durability set this back to 1 and sync_binlog to 1,',
  '# then restart the MySQL267 service. Backup of the previous file: my.ini.bak-20261214-trx-commit',
  'sync_binlog=1000',
  '',
].join('\r\n'), 'ascii');
const out = Buffer.concat([buf.subarray(0, idx), INS, buf.subarray(idx + OLD.length)]);
fs.writeFileSync(FILE, out);
const re = fs.readFileSync(FILE);
const ok = re.length === buf.length - OLD.length + INS.length &&
  re.subarray(0, idx).equals(buf.subarray(0, idx)) && re.subarray(idx + INS.length).equals(buf.subarray(idx + OLD.length));
console.log(`备份 → ${BAK}（${buf.length} 字节，md5 ${md5(buf)}）`);
console.log(`已改写：${buf.length} → ${re.length} 字节；除目标行外其余字节完全一致：${ok ? '是' : '否（异常）'}`);
const lineNo = head.split('\n').length;
console.log(`改动位置在第 ${lineNo} 行起：`);
console.log(re.subarray(idx, idx + INS.length).toString('ascii').split('\r\n').map((l, i) => `  ${lineNo + i}: ${l}`).join('\n'));
process.exit(ok ? 0 : 1);
