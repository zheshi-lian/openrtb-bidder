// scripts/_env_timing.js — 打开/关闭 .env 里的分段计时开关（SSP_TIMING=3），改完需重启服务才生效
// 按字节追加/删除、沿用文件原有换行符；不打印 .env 的其它内容。与 scripts/_trace_read.js 配合读 logs/ssp_trace.log。
// 用法：node scripts/_env_timing.js on|off
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const file = path.join(__dirname, '..', '.env');
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const mode = process.argv[2];
const buf = fs.readFileSync(file);
const has = /^SSP_TIMING=/m.test(buf.toString('utf8'));
const MARK = '# 临时：成交路径分段计时诊断（量完即删：node scripts/_env_timing.js off）';
let out;
if (mode === 'on') {
  if (has) { console.log('.env 里已有 SSP_TIMING= 行，未改动'); process.exit(0); }
  const eol = buf.includes(Buffer.from('\r\n')) ? '\r\n' : '\n';
  out = Buffer.concat([buf, Buffer.from((buf.length && buf[buf.length - 1] !== 0x0A ? eol : '') + MARK + eol + 'SSP_TIMING=3' + eol, 'utf8')]);
} else if (mode === 'off') {
  const lines = []; let start = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0A) { lines.push(buf.subarray(start, i + 1)); start = i + 1; }
  if (start < buf.length) lines.push(buf.subarray(start));
  const keep = []; let removed = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].toString('utf8').replace(/\r?\n$/, '');
    const next = lines[i + 1] ? lines[i + 1].toString('utf8').replace(/\r?\n$/, '') : '';
    if (/^SSP_TIMING=3\s*$/.test(l)) { removed++; continue; }
    if (/^\s*#/.test(l) && /^SSP_TIMING=/.test(next) && /SSP_TIMING|临时/.test(l)) { removed++; continue; }
    keep.push(lines[i]);
  }
  if (!removed) { console.log('没有找到开关行，未改动'); process.exit(0); }
  out = Buffer.concat(keep);
} else { console.error('用法：node scripts/_env_timing.js on|off'); process.exit(2); }
fs.writeFileSync(file, out);
const re = fs.readFileSync(file);
console.log(`${mode}：${buf.length} → ${re.length} 字节；现在${/^SSP_TIMING=/m.test(re.toString('utf8')) ? '已开启' : '已关闭'}分段计时（重启服务后生效）`);
