// scripts/_verify_creative_memo.js — 验证：approvedCreativesOf 的「请求内去重」行为（不启动服务、不连数据库）
// 做法：从 server.js 源码里取出这两个函数，配一个会数次数的假连接池。
// 用法：node scripts/_verify_creative_memo.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
let pass = 0, fail = 0;
const check = (name, ok, detail) => { if (ok) pass++; else fail++; console.log((ok ? '  ✓ ' : '  ✗ ') + name + (detail ? '  — ' + detail : '')); };

const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
const grab = (name) => {
  const i = src.indexOf('async function ' + name + '(');
  if (i < 0) throw new Error('没找到函数 ' + name);
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) { if (src[k] === '{') depth++; else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(i, k + 1); } }
  throw new Error('函数体未闭合 ' + name);
};
let calls = 0, failNext = false;
const fakePool = { async query(sql, params) {
  calls++;
  if (failNext) { failNext = false; throw new Error('模拟数据库瞬断'); }
  await new Promise((r) => setTimeout(r, 5));
  if (/FROM campaign_creative cc/.test(sql)) return params && params[0] === 999 ? [[]] : [[{ id: 1, title: 'A', content: 'x' }, { id: 2, title: 'B', content: 'y' }]];   // 999 = 关联表为空的计划
  return [[{ id: 9, title: 'F', content: 'z' }]];      // 回退查询（关联表为空的旧口径）
} };
const ctx = { pool: fakePool, console, Promise, Map, Object, Number, Error };
vm.createContext(ctx);
vm.runInContext(grab('approvedCreativesOf') + '\n' + grab('approvedCreativesOfLoad') + '\nthis.fn = approvedCreativesOf;', ctx);
const fn = ctx.fn;

(async () => {
  const memo = new Map();
  calls = 0;
  const rs = await Promise.all([fn(238, null, memo), fn(238, null, memo), fn(238, null, memo), fn(238, null, memo)]);
  check('同一请求内 4 次并发调用只查 1 次数据库', calls === 1, '查询次数=' + calls);
  check('4 次拿到的都是完整清单', rs.every((r) => Array.isArray(r) && r.length === 2 && r[0].title === 'A'));
  calls = 0;
  await fn(238, null, memo);
  check('之后再调用仍命中缓存（不查库）', calls === 0, '查询次数=' + calls);
  rs[0][0].title = '被我改了';
  check('返回的是拷贝：改了上一次的结果不影响下一次', (await fn(238, null, memo))[0].title === 'A');
  const memo2 = new Map();
  calls = 0;
  await fn(238, null, memo2);
  check('换一个请求（新的 Map）会重新查库 —— 不跨请求缓存', calls === 1, '查询次数=' + calls);
  calls = 0;
  await fn(238, null); await fn(238, null);
  check('不传 Map 时保持旧行为（每次都查）', calls === 2, '查询次数=' + calls);
  calls = 0;
  await fn(999, null, new Map());
  check('关联表为空时回退到 creatives.campaign_id 口径', calls === 2);
  const memo3 = new Map(); calls = 0; failNext = true;
  const r3 = await fn(238, null, memo3);
  check('第一条查询出错时回退到第二条（与旧行为一致）', Array.isArray(r3) && r3.length === 1 && r3[0].title === 'F' && calls === 2);
  calls = 0;
  const r0 = await fn(0, null, new Map());
  check('cid 无效时返回空数组且不查库', Array.isArray(r0) && r0.length === 0 && calls === 0, '查询次数=' + calls);
  console.log(`\n结果：${pass} 项通过，${fail} 项失败`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
