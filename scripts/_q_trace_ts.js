// scripts/_q_trace_ts.js — 只读：按时间顺序列出 logs/ssp_trace.log 里最后 N 条 tr- 请求（时间、端到端、事件循环延迟、≥8ms 的段）
const fs = require('fs'); const path = require('path');
const f = path.join(__dirname, '..', 'logs', 'ssp_trace.log');
const n = Number(process.argv[2] || 20);
const rows = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter((r) => r && String(r.id || '').startsWith('tr-')).slice(-n);
for (const r of rows) console.log(r.ts.slice(11, 23), `e2e=${String(r.e2e).padStart(6)}ms loop=${String(r.loop).padStart(5)}  ` + Object.entries(r.ph).filter(([, v]) => v >= 8).map(([k, v]) => `${k}=${v}`).join('  '));
