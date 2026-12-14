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

// 2026-12-04：补扫三个「名字不叫 routes_ 但确实注册路由」的根模块。
// 此前新加的 /api/advertiser/no-bid-explain 不在基线里，端点丢了 parity 也发现不了。
// 白名单只列真实注册路由的模块，避免把工具脚本里的 app 变量误当路由注册。
const EXTRA_ROUTE_MODULES = ['billing_chain.js', 'data_pipeline.js', 'oidc.js'];
const files = ['server.js'].concat(
  fs.readdirSync(ROOT).filter(f => /^routes_.*\.js$/.test(f)).concat(
    EXTRA_ROUTE_MODULES.filter(f => fs.existsSync(path.join(ROOT, f)))
  ).sort()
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
// ── 零路由不变量（2026-11-02 收官）：server.js 是纯组装根（requires + ctx 装配 + 中间件 + 启动编排），
// 不允许出现任何路由注册 —— 新路由一律进 routes_*.js 域文件。这是结构断言，不是名单：
// 没有白名单文件要维护、没有可漂移的第二事实源；将来若真要在 server.js 加路由，
// 必须显式改掉本断言（一个深思熟虑的动作，而不是顺手往清单里加一行）。
const rootRegs = [];
{
  const rootSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const RE0 = /\bapp\.(get|post|put|delete|patch|all)\s*\(/g;
  let m0;
  while ((m0 = RE0.exec(rootSrc))) {
    const line0 = rootSrc.slice(0, m0.index).split('\n').length;
    rootRegs.push('server.js:' + line0 + '  ' + m0[0].trim());
  }
}
if (rootRegs.length) {
  bad += rootRegs.length;
  console.log('\n❌ 零路由不变量破坏：server.js 出现 ' + rootRegs.length + ' 处路由注册（新路由一律进 routes_*.js）：');
  rootRegs.forEach(k => console.log('   ' + k));
} else {
  console.log('\n✅ 零路由不变量成立：server.js 路由注册数 = 0');
}

console.log('\n结果: ' + (bad ? (bad + ' FAIL') : 'PASS'));
process.exit(bad ? 1 : 0);
