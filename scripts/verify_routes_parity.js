#!/usr/bin/env node
/**
 * verify_routes_parity.js —— 路由外置的"不丢失 / 不放错"校验
 * ---------------------------------------------------------------------------
 * 为什么需要它：
 *   把路由从 server.js 搬到 routes_*.js，最容易出两类错误：
 *     ① 丢失：搬的时候剪掉了一段，新文件里忘了写 → 端点 404；
 *     ② 放错/重复：server.js 里还在，新文件里又注册一遍 → Express 命中先注册的那个，
 *        看起来能跑，但改新文件不生效（极难发现的僵尸代码）。
 *   这两类都不是语法错误，node --check 和回归都不一定抓得到。
 *
 * 做法：扫描 server.js + 所有 routes_*.js 的路由注册，得到全量清单，
 *   与基线（scripts/route_baseline.json）比对：
 *     - MISSING：基线有、现在没有 → 丢失，FAIL
 *     - DUPLICATE：同一 METHOD+PATH 被注册多次 → 放错/重复，FAIL
 *     - ADDED：现在有、基线没有 → 新增（需人工确认是有意的，并更新基线）
 *
 * 运行：node scripts/verify_routes_parity.js            校验
 *       node scripts/verify_routes_parity.js --update    重写基线
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASE = path.join(__dirname, 'route_baseline.json');
const update = process.argv.includes('--update');

const RE = /\b(?:app|router)\.(get|post|put|delete|patch)\(\s*['"`]([^'"`]+)['"`]/g;

function scanFile(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  let m;
  RE.lastIndex = 0;
  while ((m = RE.exec(src))) {
    const line = src.slice(0, m.index).split('\n').length;
    out.push({ key: m[1].toUpperCase() + ' ' + m[2], file: path.basename(file), line });
  }
  return out;
}

const files = ['server.js'].concat(
  fs.readdirSync(ROOT).filter(f => /^routes_.*\.js$/.test(f)).sort()
);
const all = [];
for (const f of files) {
  const abs = path.join(ROOT, f);
  if (!fs.existsSync(abs)) continue;
  all.push(...scanFile(abs));
}

const byKey = {};
all.forEach(r => { (byKey[r.key] = byKey[r.key] || []).push(r.file + ':' + r.line); });
const keys = Object.keys(byKey).sort();
const dup = keys.filter(k => byKey[k].length > 1);

console.log('路由清单：' + all.length + ' 条注册 / ' + keys.length + ' 个唯一端点 / 文件 ' + files.length + ' 个');

if (update) {
  fs.writeFileSync(BASE, JSON.stringify({ updated: new Date().toISOString(), count: keys.length, routes: keys }, null, 1), 'utf8');
  console.log('基线已写入 ' + path.relative(ROOT, BASE) + ' （' + keys.length + ' 个端点）');
  process.exit(0);
}

if (!fs.existsSync(BASE)) { console.log('无基线，先跑 --update'); process.exit(1); }
const base = JSON.parse(fs.readFileSync(BASE, 'utf8'));
const baseSet = new Set(base.routes);
const nowSet = new Set(keys);

const missing = base.routes.filter(k => !nowSet.has(k));
const added = keys.filter(k => !baseSet.has(k));

let bad = 0;
if (missing.length) { bad += missing.length; console.log('\n❌ 丢失 ' + missing.length + ' 个端点：'); missing.forEach(k => console.log('   ' + k)); }
if (dup.length) { bad += dup.length; console.log('\n❌ 重复注册 ' + dup.length + ' 个端点（同一端点在多处注册，改新文件不生效）：'); dup.forEach(k => console.log('   ' + k + '  →  ' + byKey[k].join(' , '))); }
if (added.length) { console.log('\n⚠️  新增 ' + added.length + ' 个端点（确认有意的请跑 --update）：'); added.forEach(k => console.log('   + ' + k)); }

if (!missing.length && !dup.length && !added.length) console.log('\n✅ 与基线完全一致：无丢失、无重复、无新增');
console.log('\n结果: ' + (bad ? (bad + ' FAIL') : 'PASS'));
process.exit(bad ? 1 : 0);
