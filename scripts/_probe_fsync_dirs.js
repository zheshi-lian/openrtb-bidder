// scripts/_probe_fsync_dirs.js — 诊断脚本：在几个目录里交替做「追加 1 字节并 fsync」，比较各自的落盘延迟
// 用途：同一块盘上，被杀毒软件排除的目录 vs 未排除的目录，延迟是否不同（判定实时扫描是不是卡顿来源）。
// 用法：node scripts/_probe_fsync_dirs.js [持续秒数=120] [间隔毫秒=500] <目录1> <目录2> ...
'use strict';
const fs = require('fs');
const path = require('path');
const secs = Number(process.argv[2] || 120), gapMs = Number(process.argv[3] || 500);
const dirs = process.argv.slice(4);
if (!dirs.length) { console.error('用法：node scripts/_probe_fsync_dirs.js [秒数] [间隔ms] <目录1> <目录2> ...'); process.exit(2); }
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const out = dirs.map((d) => {
  const file = path.join(d, '.fsync_probe_' + process.pid);
  return { label: d, file, fd: fs.openSync(file, 'a'), ms: [], slow: [] };
});
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return `${s.length} 次  中位 ${q(0.5).toFixed(2)}  P90 ${q(0.9).toFixed(1)}  P99 ${q(0.99).toFixed(1)}  最大 ${q(1).toFixed(1)} ms；≥8ms ${a.filter((x) => x >= 8).length}/${a.length}，≥20ms ${a.filter((x) => x >= 20).length}/${a.length}`; };
(async () => {
  const t0 = Date.now();
  // 每一轮打乱目录顺序，避免「先写的那个总要等前一个的盘缓存」的顺序偏差
  let round = 0;
  while (Date.now() - t0 < secs * 1000) {
    const order = out.map((_, i) => i).sort(() => Math.random() - 0.5);
    for (const i of order) {
      const d = out[i], t = now();
      try { fs.writeSync(d.fd, 'x'); fs.fsyncSync(d.fd); const e = now() - t; d.ms.push(e); if (e >= 20) d.slow.push(Math.round((Date.now() - t0) / 1000)); } catch (e) { d.ms.push(NaN); }
    }
    round++;
    await new Promise((r) => setTimeout(r, gapMs));
  }
  for (const d of out) {
    fs.closeSync(d.fd); try { fs.unlinkSync(d.file); } catch (e) {}
    console.log(`${d.label}\n    ${stat(d.ms)}\n    ≥20ms 出现的时刻（秒）：${d.slow.slice(0, 60).join(' ')}${d.slow.length > 60 ? ' …' : ''}`);
  }
})();
