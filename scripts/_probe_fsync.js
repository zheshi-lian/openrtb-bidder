// scripts/_probe_fsync.js — 诊断脚本：同一台机器上两块盘的「真实落盘延迟」对照（每次往文件追加 1 字节并 fsync，记耗时）
// 不碰数据库，不经过服务；用来回答「换一块盘，等提交落盘的时间会差多少」。
// 用法：node scripts/_probe_fsync.js [持续秒数=120] [间隔毫秒=500]
const fs = require('fs');
const os = require('os');
const path = require('path');
const secs = Number(process.argv[2] || 120), gapMs = Number(process.argv[3] || 500);
const now = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const drives = [
  ['D:（数据库所在盘）', path.join(__dirname, '..', 'logs', '.fsync_probe')],
  ['C:', path.join(os.tmpdir(), '.fsync_probe')],
];
const stat = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  return `${s.length} 次  中位 ${q(0.5).toFixed(2)}  P90 ${q(0.9).toFixed(1)}  P99 ${q(0.99).toFixed(1)}  最大 ${q(1).toFixed(1)} ms；≥8ms 的占 ${(100 * a.filter((x) => x >= 8).length / a.length).toFixed(1)}%`; };
(async () => {
  const out = drives.map(([label, file]) => ({ label, file, fd: fs.openSync(file, 'a'), ms: [], slow: [] }));
  const t0 = Date.now();
  while (Date.now() - t0 < secs * 1000) {
    for (const d of out) {
      const t = now();
      try { fs.writeSync(d.fd, 'x'); fs.fsyncSync(d.fd); const e = now() - t; d.ms.push(e); if (e >= 8) d.slow.push([Math.round((Date.now() - t0) / 1000), +e.toFixed(0)]); } catch (err) { d.ms.push(NaN); }
    }
    await new Promise((r) => setTimeout(r, gapMs));
  }
  for (const d of out) {
    fs.closeSync(d.fd); try { fs.unlinkSync(d.file); } catch (e) {}
    console.log(`${d.label.padEnd(10)} ${stat(d.ms)}`);
    if (d.slow.length) console.log(`   卡顿出现的时刻（秒,耗时ms）：${d.slow.slice(0, 40).map((x) => x.join(',')).join('  ')}${d.slow.length > 40 ? ' …' : ''}`);
  }
})();
