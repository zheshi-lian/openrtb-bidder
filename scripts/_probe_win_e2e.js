// scripts/_probe_win_e2e.js — 诊断脚本（向本机 /ssp/bid 发少量成交请求，带 x-test-write）
// 目的：按真实低频节奏（轮间隔毫秒）打成交请求，记录客户端侧端到端耗时；
//       服务端分段明细由 SSP_TIMING=3 写到 logs/ssp_trace.log（请求 id 前缀 tr-，用 scripts/_trace_read.js 汇总）。
// 每轮都会真实成交并扣费（星座账户每笔约 ¥0.008）。
// ⚠ 反作弊按「设备」每分钟 30 个请求限流，且本机所有测试脚本共用同一个设备身份：间隔别小于 4 秒；被拦的请求（nbr=3）不计入统计。
// 用法：node scripts/_probe_win_e2e.js [轮数=4] [轮间隔毫秒=4000] [首轮前空闲毫秒=0]
const lib = require('./_probe_win_e2e_lib.js');
const sleep = lib.sleep;

(async () => {
  const rounds = Number(process.argv[2] || 4);
  const gapMs = Number(process.argv[3] || 4000);
  const idleMs = Number(process.argv[4] || 0);
  if (idleMs) await sleep(idleMs);
  const out = [];
  for (let i = 0; i < rounds; i++) {
    if (i) await sleep(gapMs);
    const r = await lib.winRequest(String(i));
    out.push(r);
    console.log(`#${i + 1} e2e=${r.ms.toFixed(1)}ms status=${r.status} nbr=${r.nbr || '-'} seats=${r.seats}${r.blocked ? '（反作弊限流，不计入）' : ''} cid=${r.cid}`);
  }
  const fills = out.filter((r) => r.seats > 0).map((r) => r.ms).sort((a, b) => a - b);
  const blocked = out.filter((r) => lib.isBlocked(r)).length;
  if (fills.length) {
    const q = (p) => fills[Math.min(fills.length - 1, Math.floor(fills.length * p))].toFixed(1);
    console.log(`成交 ${fills.length}/${rounds}：min=${q(0)} 中位=${q(0.5)} P90=${q(0.9)} max=${q(1)} ms；≤100ms 的占 ${(100 * fills.filter((x) => x <= 100).length / fills.length).toFixed(0)}%${blocked ? `（另有 ${blocked} 笔被反作弊限流，不计入）` : ''}`);
  } else console.log(`无成交（${rounds} 轮${blocked ? '，全部被反作弊限流' : ''}）`);
})().catch((e) => { console.error(e && e.message); process.exit(1); });
