// scripts/_probe_win_burst.js — 诊断脚本：一批同时到达的成交请求，各自的端到端耗时
// 用途：看并发成交时是否互相排队（同一广告主的扣费要锁余额行，同一时刻只能有一笔在扣）。
// 每批都会真实成交扣费（星座账户每笔约 ¥0.008）；批数与并发别开大。
// ⚠ 反作弊按「设备」每分钟 30 个请求限流，且本机所有测试脚本共用同一个设备身份：被拦的请求（nbr=3）不计入统计。
// 用法：node scripts/_probe_win_burst.js [每批并发数=5] [批数=2] [批间隔毫秒=60000]
const lib = require('./_probe_win_e2e_lib.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) / 2)]; };

(async () => {
  const n = Number(process.argv[2] || 5), batches = Number(process.argv[3] || 2), gapMs = Number(process.argv[4] || 60000);
  await lib.waitUnblocked();                      // 先等额度空出来（这一笔会真实成交，不计入下面的统计）
  const fills = [];
  for (let b = 0; b < batches; b++) {
    if (b) await sleep(gapMs);
    const rs = await Promise.all(Array.from({ length: n }, (_, i) => lib.winRequest('b' + b + 'i' + i)));
    const ok = rs.filter((r) => r.seats > 0), blocked = rs.filter((r) => lib.isBlocked(r)).length;
    rs.filter((r) => r.seats > 0).forEach((r) => fills.push(r.ms));
    const ms = ok.map((r) => r.ms).sort((x, y) => x - y);
    console.log(`第 ${b + 1} 批 ${n} 并发：成交 ${ok.length}/${n}${blocked ? `（其中 ${blocked} 笔被反作弊限流，不计入）` : ''}  各笔耗时 ${ms.length ? ms.map((x) => x.toFixed(0)).join(' / ') : '-'} ms  中位 ${ms.length ? med(ms).toFixed(0) : '-'}  最慢 ${ms.length ? ms[ms.length - 1].toFixed(0) : '-'}`);
  }
  if (!fills.length) { console.log('\n没有一笔成交（多半是被反作弊限流），无法统计'); process.exit(3); }
  const q = (p) => fills[Math.min(fills.length - 1, Math.floor(fills.length * p))].toFixed(0);
  console.log(`\n合计 ${fills.length} 笔成交：最快 ${q(0)}  中位 ${q(0.5)}  P90 ${q(0.9)}  最慢 ${q(1)} ms；≤100ms 的占 ${(100 * fills.filter((x) => x <= 100).length / fills.length).toFixed(0)}%`);
})().catch((e) => { console.error(e && e.message); process.exit(1); });
