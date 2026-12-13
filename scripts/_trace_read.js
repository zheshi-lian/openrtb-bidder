// scripts/_trace_read.js — 读取 logs/ssp_trace.log（SSP_TIMING=3 的分段明细）并汇总
// 用法：node scripts/_trace_read.js [请求 id 前缀=tr-] [只看最后 N 条=全部]
const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'logs', 'ssp_trace.log');
const prefix = process.argv[2] || 'tr-';
const lastN = Number(process.argv[3] || 0);
if (!fs.existsSync(file)) { console.log('没有 ' + file); process.exit(0); }
let rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } })
  .filter((r) => r && String(r.id || '').startsWith(prefix));
if (lastN) rows = rows.slice(-lastN);
if (!rows.length) { console.log('没有匹配 ' + prefix + ' 的记录'); process.exit(0); }

const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor((s.length - 1) / 2)]; };
const sum = {};
for (const r of rows) {
  console.log(`${String(r.id).slice(0, 14)} e2e=${String(r.e2e).padStart(6)}ms seats=${r.seats} nbr=${r.nbr || '-'}  gc=${r.gc ?? '-'}(max ${r.gcMax ?? '-'})  loop=${r.loop ?? '-'}  rss${r.rss >= 0 ? '+' : ''}${r.rss ?? '-'}MB→${r.rssMB ?? '-'}MB  ` +
    Object.entries(r.ph).filter(([, v]) => v >= 0.2).map(([k, v]) => `${k}=${v}`).join('  '));
  for (const [k, v] of Object.entries(r.ph)) (sum[k] = sum[k] || []).push(v);
}
const fills = rows.filter((r) => r.seats > 0).map((r) => r.e2e).sort((a, b) => a - b);
console.log(`\n成交 ${fills.length}/${rows.length}：e2e min=${fills[0]} 中位=${med(fills)} max=${fills[fills.length - 1]} ms`);
const order = rows[rows.length - 1].ph;
// 段名 = 该段的【起点】标记；含义如下（读数时别把段名当成它前面那一步）：
const MEAN = { start: '入口到单元校验', pre_ac: '身份/品牌安全(同步)', ac: '反作弊', wf: '瀑布规则缓存', ab: '实验缓存', hot: '内核询价', tier: '素材预检查①(读)',
  pre_q1: '素材预检查②(读)', pre: '拍卖占位(写)', claim: '胜出行(写)', flush: '进入扣费核心', 'n:begin': '账本行写入', 'n:ledger': '计划行加锁读',
  'n:crow': '测试态判定', 'n:tier': '余额行加锁读', 'n:bal': '扣预算+扣余额+日花费(写)', notify: '提交 COMMIT', 'n:commit': '提交后处理',
  notify_end: '成交后记账(同步)', cc: '查计划锁定素材(读)', pick: '选素材', build: '构造响应', tail: '下发策略' };
console.log('各段中位数（ms）：' + Object.keys(order).filter((k) => med(sum[k]) >= 0.05).map((k) => `${MEAN[k] || k}=${med(sum[k])}`).join('  '));
const total = Object.keys(order).reduce((a, k) => a + med(sum[k]), 0);
console.log('各段中位数相加 =', total.toFixed(1), 'ms');
const TH = 8;
const stalled = Object.keys(order).filter((k) => sum[k].some((v) => v >= TH));
console.log('出现 >=8ms 卡顿的段（次数/最大值）：' + (stalled.map((k) => `${MEAN[k] || k} ${sum[k].filter((v) => v >= TH).length}次/${Math.max(...sum[k])}ms`).join('  ') || '无'));
