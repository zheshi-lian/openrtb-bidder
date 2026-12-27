// scripts/_verify_hot_cache.js — 验证：热表保活在「缓冲池被冲过」之后能自动把成交路径的页读回内存
// 步骤：① 等保活刚跑完一轮（保证接下来约 60 秒内不会再跑）→ ② 用 scripts/_evict_buffer_pool.js 把缓冲池冲一遍（至少灌入 110MB）
//       → ③ 立刻发几笔成交（预期：物理读页明显，成交变慢）→ ④ 等保活的下一轮 → ⑤ 再发几笔（预期：读盘大幅下降；
//       头一两笔仍可能读几页——真实成交还会碰空跑没覆盖的内部页）
// 前提：服务已在跑且已接入 hot_cache（状态文件 logs/hot_cache_status.json 的 runs 在增长）。
// 成本：每段成交探针另带 1 笔反作弊预检，共约 12 笔真实成交（星座账户约 ¥0.10）。
// 用法：node scripts/_verify_hot_cache.js [冷样本笔数=4] [热样本笔数=6]
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const STATUS = path.join(__dirname, '..', 'logs', 'hot_cache_status.json');
const status = () => { try { return JSON.parse(fs.readFileSync(STATUS, 'utf8')); } catch (e) { return null; } };
const run = (args) => { const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 150000 }); return (r.stdout || '') + (r.stderr || ''); };
// 从探针输出里取每笔的「物理读页」与耗时
const parse = (out) => out.split(/\r?\n/).filter((l) => /^#\s*\d+\s+[\d.]+ms/.test(l)).map((l) => ({ ms: Number((l.match(/#\s*\d+\s+([\d.]+)ms/) || [])[1]), reads: Number((l.match(/物理读页\+?(\d+)/) || [0, 0])[1]), seats: Number((l.match(/席位=(\d)/) || [0, 0])[1]) }));
const sum = (a) => a.reduce((t, x) => t + x.reads, 0);

(async () => {
  const coldN = Number(process.argv[2] || 4), warmN = Number(process.argv[3] || 6);
  const s0 = status();
  if (!s0 || !s0.enabled) { console.log('保活没在跑（状态文件不存在或已关闭）—— 先重启服务接入 hot_cache'); process.exit(2); }
  console.log(`保活已跑 ${s0.runs} 轮，上一轮 ${s0.last ? s0.last.at : '-'}；等它跑完下一轮再开始…`);
  let base = s0.runs;
  for (let i = 0; i < 80 && status().runs === base; i++) await sleep(1000);
  const s1 = status();
  console.log(`保活第 ${s1.runs} 轮刚结束（${s1.last.at}，本轮读回 ${s1.last.pagesRead} 页）—— 现在把缓冲池冲一遍`);
  console.log(run([path.join(__dirname, '_evict_buffer_pool.js'), '25', '4', '100', '110']).trim());
  const coldOut = run([path.join(__dirname, '_probe_stall.js'), String(coldN), '4000']);
  const cold = parse(coldOut);
  console.log(`③ 冲过之后、保活还没来得及跑：${cold.length} 笔成交，物理读页合计 ${sum(cold)} 次，其中 >0 的 ${cold.filter((x) => x.reads > 0).length} 笔；耗时 ${cold.map((x) => x.ms.toFixed(0)).join(' / ')} ms`);
  base = s1.runs;
  for (let i = 0; i < 90 && status().runs === base; i++) await sleep(1000);
  const s2 = status();
  console.log(`④ 保活第 ${s2.runs} 轮：${s2.last ? s2.last.at + '，' + s2.last.ms + 'ms，读回 ' + s2.last.pagesRead + ' 页' : '还没跑（超时）'}`);
  const warmOut = run([path.join(__dirname, '_probe_stall.js'), String(warmN), '4000']);
  const warm = parse(warmOut);
  console.log(`⑤ 保活跑过之后：${warm.length} 笔成交，物理读页合计 ${sum(warm)} 次，其中 >0 的 ${warm.filter((x) => x.reads > 0).length} 笔；耗时 ${warm.map((x) => x.ms.toFixed(0)).join(' / ')} ms`);
  const okCold = cold.length === coldN && sum(cold) > 0, okWarm = warm.length === warmN && sum(warm) <= Math.max(1, Math.floor(sum(cold) / 4));
  console.log(`\n结果：${okCold ? '✓' : '✗'} 冲过之后确实回盘读页（复现了问题）；${okWarm ? '✓' : '✗'} 保活一轮之后读盘大幅下降（${sum(cold)} 次 / ${cold.length} 笔 → ${sum(warm)} 次 / ${warm.length} 笔）`);
  process.exit(okWarm ? 0 : 1);
})().catch((e) => { console.error(e && e.message); process.exit(2); });
