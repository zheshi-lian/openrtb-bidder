// scripts/_probe_loop.js — 诊断脚本：独立小进程，逐秒记录「事件循环最大延迟」，看这台机器此刻会不会把一个
// 几乎不占 CPU 的 Node 进程卡住。与服务端日志（logs/ssp_trace.log 的 loop 字段）对照时间点，可区分
// 「整机/系统层面的卡顿（两边同时卡）」与「服务进程自己的同步阻塞（只有服务端卡）」。
// 用法：node scripts/_probe_loop.js [持续秒数=90] [进程优先级 abovenormal|normal|below normal=abovenormal]
'use strict';
const os = require('os');
const { monitorEventLoopDelay, performance } = require('perf_hooks');
const secs = Number(process.argv[2] || 90);
const want = String(process.argv[3] || 'abovenormal').replace(/ /g, '_').toUpperCase();
try { os.setPriority(0, os.constants.priority['PRIORITY_' + want]); } catch (e) { console.error('设置优先级失败', e.message); }
const h = monitorEventLoopDelay({ resolution: 2 });
h.enable();
const t0 = Date.now();
console.log(`开始：优先级 ${want}（当前 pid ${process.pid}，逻辑核 ${os.cpus().length}，空闲内存 ${(os.freemem() / 1048576).toFixed(0)}MB）`);
let maxAll = 0; const perSec = [];
const timer = setInterval(() => {
  const s = Math.floor((Date.now() - t0) / 1000);
  const mx = h.max / 1e6; h.reset();
  perSec.push(mx); if (mx > maxAll) maxAll = mx;
  if (mx >= 8) console.log(`  ${new Date().toISOString().slice(11, 23)}  第 ${String(s).padStart(3)} 秒  事件循环最大延迟 ${mx.toFixed(1)}ms  空闲内存 ${(os.freemem() / 1048576).toFixed(0)}MB`);
}, 1000);
setTimeout(() => {
  clearInterval(timer);
  const s = [...perSec].sort((a, b) => a - b); const q = (p) => s[Math.min(s.length - 1, Math.floor(s.length * p))];
  console.log(`结束：${perSec.length} 秒；逐秒最大延迟 中位 ${q(0.5).toFixed(1)}  P90 ${q(0.9).toFixed(1)}  最大 ${maxAll.toFixed(1)} ms；≥8ms 的秒数 ${perSec.filter((x) => x >= 8).length}/${perSec.length}`);
  process.exit(0);
}, secs * 1000);
