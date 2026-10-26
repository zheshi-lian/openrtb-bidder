/* audit_route_coverage.js —— 端点覆盖审计（双向）
 *
 * 方向 A：回归脚本在调、但服务端没注册 → 实际会 404（假绿）。
 * 方向 B：服务端注册了、但全仓没有任何地方引用 → 孤儿端点（能力写了没人用得上）。
 *
 * 为什么要有方向 B（2026-10-26 走查结论，最贵的那类缺陷长这样）：
 *   /api/account/forgot + /reset + 真 SMTP 全实现了，public 下 0 个页面调用 →
 *   客户忘密码只能永久失去账户；/api/creatives/:id/diagnosis 实现了、0 调用；
 *   adv_campaign.target_units 连竞价热路径过滤都写了、前端没有选择器。
 *   三件事的共同点是：后端记为 done，验收停在"接口返回 200"，没人确认"用户能不能走到它"。
 *
 * 怎么用：
 *   node scripts/audit_route_coverage.js           审计（新增孤儿会让退出码 = 1）
 *   node scripts/audit_route_coverage.js --init     重建基线（接受当前全部孤儿为存量）
 *
 * 基线：scripts/orphan_routes_baseline.json。存量孤儿不阻断（历史债），
 * 但**新增**孤儿必须接线或显式写进 allow 并注明原因 —— 只防增量，不要求一次还清。
 *
 * ⚠ 匹配必须精确到路径：/api/osint/fetch-log 与 /api/osint/status 前缀相同，
 *    前缀匹配会把缺失的具体路径误判为已覆盖（假阴性）。:param 规范化成 [^/]+。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'orphan_routes_baseline.json');
const INIT = process.argv.includes('--init');

// '/api/x/:id' → /^\/api\/x\/[^/]+$/
function pathToRe(p) {
  const esc = p
    .replace(/:[A-Za-z0-9_]+/g, '\u0001')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\u0001/g, '[^/]+');
  return new RegExp('^' + esc + '$');
}

function collectRoutes(file, out) {
  let src;
  try { src = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  // all/patch 也算注册：/api/track/mmp-postback 就是用 app.all 挂的（此前只认 get/post/put/delete，
  // 会把它误报成"未注册"）。
  const re = /app\.(get|post|put|delete|patch|all)\(\s*['"`](\/api\/[^'"`]*)['"`]/g;
  let m;
  while ((m = re.exec(src))) out.add(m[2]);
}

const routeSet = new Set();
collectRoutes(path.join(ROOT, 'server.js'), routeSet);
const routeFiles = fs.readdirSync(ROOT).filter((f) => /^routes_.*\.js$/.test(f));
routeFiles.forEach((f) => collectRoutes(path.join(ROOT, f), routeSet));
const routeRes = Array.from(routeSet).map((p) => [p, pathToRe(p)]);

// ── 方向 A：回归脚本调用但未注册 ──────────────────────────────
const called = new Map();
for (const fn of fs.readdirSync(ROOT)) {
  if (!/^verify_.*\.js$/.test(fn)) continue;
  const src = fs.readFileSync(path.join(ROOT, fn), 'utf8');
  const re = /['"`](\/api\/[A-Za-z0-9\-_/]*)['"`]/g;
  let m;
  while ((m = re.exec(src))) {
    if (!called.has(m[1])) called.set(m[1], fn);
  }
}
const missing = [];
const loose = [];   // 拼接写法：调用的是集合路径（/x/），服务端只注册了 /x/:id —— 能调通，只是写法糙
called.forEach((fn, p) => {
  const clean = p.split('?')[0].replace(/\/$/, '');
  if (routeRes.some(([, re]) => re.test(clean))) return;
  // 拼接/前缀写法：脚本里写 '/api/x/loop/'（断言页面是否含该串）或 '/api/x/'+id，
  // 服务端注册的是 /api/x/loop/:id 或 /api/x/loop/status —— 能调通，不算缺失。
  if (routeRes.some(([rp]) => rp.startsWith(clean + '/'))) { loose.push({ path: p, from: fn }); return; }
  missing.push({ path: p, from: fn });
});

// ── 方向 B：注册了但没人引用（孤儿）────────────────────────────
// 收集 public/ docs/ scripts/ 下所有 html|js|md 里出现的 '/api/...' 字符串。
// 先抹掉路由定义语句本身（否则 app.get('/api/x') 里的字符串会被当成"引用"，永远查不出孤儿）。
function collectRefs() {
  const refs = new Set();
  const fromFile = (p) => {
    if (/改前备份|_backup|\.min\./.test(path.basename(p))) return;   // 备份不算引用
    let src;
    try { src = fs.readFileSync(p, 'utf8'); } catch (err) { return; }
    src = src.replace(/app\.(get|post|put|delete|patch|all)\(\s*['"`][^'"`]*['"`]/g, '');
    const re = /['"`](\/api\/[A-Za-z0-9\-_/]*)['"`]/g;
    let m;
    while ((m = re.exec(src))) refs.add(m[1].split('?')[0].replace(/\/$/, ''));
  };
  const walk = (dir) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === 'uploads' || e.name === 'data') continue;
        walk(p);
      } else if (/\.(html|js|md)$/.test(e.name)) fromFile(p);
    }
  };
  ['public', 'docs', 'scripts'].forEach((d) => walk(path.join(ROOT, d)));
  // 根目录的 verify_*.js（历史原因没进 scripts/，如 verify_modules_abcd.js）也是真实调用方
  fs.readdirSync(ROOT).filter((f) => /^verify_.*\.js$/.test(f)).forEach((f) => fromFile(path.join(ROOT, f)));
  return refs;
}
const refs = collectRefs();
const orphans = routeRes
  .filter(([p, re]) => !Array.from(refs).some((r) => re.test(r)))
  .map(([p]) => p)
  .sort();

let baseline = { allow: [] };
try { baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch (e) {}
const allow = new Set(baseline.allow || []);

const fresh = orphans.filter((p) => !allow.has(p));   // 新增孤儿：必须处理
const fixed = Array.from(allow).filter((p) => !orphans.includes(p)); // 存量已接线

console.log('═'.repeat(66));
console.log('路由覆盖审计（双向 · 精确匹配）');
console.log('═'.repeat(66));
console.log('服务端已注册 /api 路由: %d 条（server.js + %d 个 routes_*）', routeSet.size, routeFiles.length);
console.log('全仓引用到的 /api 路径: %d 个', refs.size);
console.log('');

console.log('[A] 回归脚本调用但服务端未注册（会 404）');
if (!missing.length) console.log('  ✓ 无');
else missing.forEach((x) => console.log('  ✗ %s  ← %s', x.path, x.from));
if (loose.length) {
  console.log('  · 以下为拼接写法（调用集合路径、服务端注册的是 :id 子路径），能调通，不算缺失：');
  loose.forEach((x) => console.log('      %s  ← %s', x.path, x.from));
}
console.log('');

console.log('[B] 孤儿端点（已注册、全仓无引用）：%d 条', orphans.length);
console.log('    基线存量: %d 条 · 本次新增: %d 条 · 基线中已接线: %d 条', allow.size, fresh.length, fixed.length);
if (INIT) {
  fs.writeFileSync(BASELINE, JSON.stringify({
    generated_at: new Date().toISOString(),
    note: '存量孤儿白名单：历史债，不阻断；新增孤儿必须接线或在此注明原因。',
    allow: orphans,
  }, null, 2), 'utf8');
  console.log('    → 已重建基线（%d 条写入 orphan_routes_baseline.json）', orphans.length);
} else {
  if (fresh.length) {
    console.log('    ✗ 新增孤儿（必须接线，或写进基线 allow 并注明原因）：');
    fresh.forEach((p) => console.log('       %s', p));
  }
  if (fixed.length) {
    console.log('    ✓ 已接线（可从基线移除）：');
    fixed.forEach((p) => console.log('       %s', p));
  }
}
console.log('═'.repeat(66));

const fail = missing.length > 0 || (!INIT && fresh.length > 0);
if (fail) {
  console.log('结果: FAIL（方向 A 缺失 %d / 新增孤儿 %d）', missing.length, fresh.length);
  process.exit(1);
}
console.log('结果: PASS');
