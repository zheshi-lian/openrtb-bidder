/* audit_route_coverage.js —— 审计"回归脚本在调、但服务端没注册"的端点
 *
 * 做法：
 *   ① 从 server.js 及其 require 的 routes_*.js 收集所有 app.get/post/put/delete('/api/...')
 *   ② 从 verify_*.js 收集所有 '/api/...' 字符串
 *   ③ 取差集（【精确匹配】，:param 规范化成 [^/]+）
 *
 * ⚠ 不能用"前缀匹配"判定：/api/osint/fetch-log 与 /api/osint/status 前缀相同，
 *    前缀匹配会把缺失的具体路径误判为已覆盖（假阴性）。必须精确到路径。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');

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
  const re = /app\.(get|post|put|delete)\(\s*['"`](\/api\/[^'"`]*)['"`]/g;
  let m;
  while ((m = re.exec(src))) out.add(m[2]);
}

const routeSet = new Set();
collectRoutes(path.join(ROOT, 'server.js'), routeSet);
const routeFiles = fs.readdirSync(ROOT).filter((f) => /^routes_.*\.js$/.test(f));
routeFiles.forEach((f) => collectRoutes(path.join(ROOT, f), routeSet));

const routeRes = Array.from(routeSet).map((p) => [p, pathToRe(p)]);

// 回归脚本调用的端点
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
called.forEach((fn, p) => {
  const clean = p.split('?')[0].replace(/\/$/, '');
  const hit = routeRes.some(([, re]) => re.test(clean));
  if (!hit) missing.push({ path: p, from: fn });
});

console.log('═'.repeat(66));
console.log('路由覆盖审计（精确匹配）');
console.log('═'.repeat(66));
console.log('服务端已注册 /api 路由: %d 条（server.js + %d 个 routes_*）', routeSet.size, routeFiles.length);
console.log('回归脚本调用的端点: %d 个', called.size);
console.log('');

if (!missing.length) {
  console.log('✓ 无缺失：回归脚本调用的所有端点均已注册');
} else {
  console.log('✗ 以下端点被调用但【未注册】（实际会 404）：');
  missing.forEach((x) => console.log('   %s\n       ← 调用方: %s', x.path, x.from));
}
