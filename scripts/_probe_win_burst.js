// scripts/_probe_win_burst.js — 诊断脚本：一批同时到达的成交请求，各自的端到端耗时
// 用途：看并发成交时是否互相排队（同一广告主的扣费要锁余额行，同一时刻只能有一笔在扣）。
// 每批都会真实成交扣费（星座账户每笔约 ¥0.008）；批数与并发别开大（反作弊对同 IP 的突发有限流）。
// 用法：node scripts/_probe_win_burst.js [每批并发数=5] [批数=3] [批间隔毫秒=30000]
const winRequest = require('./_probe_win_e2e_lib.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const n = Number(process.argv[2] || 5), batches = Number(process.argv[3] || 3), gapMs = Number(process.argv[4] || 30000);
  const all = [];
  for (let b = 0; b < batches; b++) {
    if (b) await sleep(gapMs);
    const rs = await Promise.all(Array.from({ length: n }, (_, i) => winRequest('b' + b + 'i' + i)));
    const ms = rs.map((r) => r.ms).sort((x, y) => x - y);
    const fills = rs.filter((r) => r.seats > 0).length;
    console.log(`第 ${b + 1} 批 ${n} 并发：成交 ${fills}/${n}  各笔耗时 ${ms.map((x) => x.toFixed(0)).join(' / ')} ms  中位 ${ms[Math.floor((ms.length - 1) / 2)].toFixed(0)}  最慢 ${ms[ms.length - 1].toFixed(0)}`);
    rs.forEach((r) => all.push(r));
  }
  const ms = all.filter((r) => r.seats > 0).map((r) => r.ms).sort((x, y) => x - y);
  const q = (p) => ms[Math.min(ms.length - 1, Math.floor(ms.length * p))].toFixed(0);
  console.log(`\n合计 ${ms.length} 笔成交：最快 ${q(0)}  中位 ${q(0.5)}  P90 ${q(0.9)}  最慢 ${q(1)} ms；≤100ms 的占 ${(100 * ms.filter((x) => x <= 100).length / ms.length).toFixed(0)}%`);
})().catch((e) => { console.error(e); process.exit(1); });
