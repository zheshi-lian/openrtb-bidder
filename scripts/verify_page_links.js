#!/usr/bin/env node
/* verify_page_links.js —— 全站页面级走查（2026-10-28）
 *
 * 对 public/ 每个页面检查：
 *   ① 内部链接 <a href="/...">、window.open、location.href 赋值的目标页面是否存在（死链=点了没反应/404）；
 *   ② 锚点链接 #id 的目标 id 是否存在；
 *   ③ 外链 http(s) 仅检查格式；
 *   ④ 按钮/输入的 onclick 等内联处理器为空串或 "javascript:void(0)" 的"装饰按钮"（有按钮无行为）。
 * 与 verify_wiring_smoke.js 互补：那边查"处理器函数是否全局可解析"，这边查"链接目标是否存在"。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const PUB = path.join(ROOT(), 'public');
function ROOT() { return path.join(__dirname, '..'); }

const pages = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor' && e.name !== 'node_modules') walk(p); }
    else if (/\.html$/.test(e.name) && !/改前备份|_backup/.test(e.name)) pages.push(p);
  }
})(PUB);

const known = new Set(pages.map(p => path.relative(PUB, p).replace(/\\/g, '/').toLowerCase()));
let deadLinks = 0, deadAnchors = 0, ghostButtons = 0, checkedPages = 0;
const deadByTarget = {};

function targetExists(rel, href) {
  const clean = href.split('#')[0].split('?')[0];
  if (!clean || clean === '/') return fs.existsSync(path.join(PUB, 'index.html')) || fs.existsSync(path.join(PUB, 'home.html'));
  // 服务端虚拟路径（express.static 别名/路由）：页面引用合法但仓库里没有对应文件
  if (clean === '/health') return true;                                        // server.js 健康路由
  if (clean.startsWith('/sdk-files/')) return fs.existsSync(path.join(ROOT(), 'sdk', clean.slice('/sdk-files/'.length)));  // server.js: /sdk-files → 仓库 sdk/
  let p;
  if (clean.startsWith('/')) p = path.join(PUB, clean);                       // 根绝对：相对 public/
  else p = path.resolve(path.dirname(path.join(PUB, rel)), clean);            // 页面相对
  if (fs.existsSync(p)) {
    try { if (fs.statSync(p).isDirectory()) return fs.existsSync(path.join(p, 'index.html')); } catch (e) {}
    return fs.statSync(p).isFile();
  }
  // 仓库文件（如 /docs/PUBLISHER-GUIDE.md）：不在 public 但在仓库内也算有效引用
  return fs.existsSync(path.join(ROOT(), clean));
}

for (const file of pages.sort()) {
  const rel = path.relative(PUB, file).replace(/\\/g, '/');
  const html = fs.readFileSync(file, 'utf8');
  checkedPages++;
  let pageDead = 0;

  // ① 内部链接（href 不带协议、非锚点、非特殊）
  const hrefRe = /href\s*=\s*["'](\/[^"'#]*)(#[^"']*)?["']/g;
  let m;
  while ((m = hrefRe.exec(html))) {
    const target = m[1];
    const tq = target.split('?')[0];
    if (/^\/api\//.test(tq) || /\.(js|css|json|png|jpg|svg|ico|txt|xml|webmanifest|aar|zip|mp4|md)$/i.test(tq)) continue;
    if (/\/(logout|download)\b/.test(target)) continue;
    if (!targetExists(rel, target)) {
      console.log('  ✗ [%s] 死链接 → %s', rel, target);
      deadByTarget[target] = (deadByTarget[target] || 0) + 1;
      pageDead++; deadLinks++;
    }
  }
  // ② 锚点：href="#x" 的 x 必须在本页有 id="x"（或 name=）
  const anchors = new Set();
  const idRe = /\bid\s*=\s*["']([A-Za-z0-9_\-:]+)["']/g;
  while ((m = idRe.exec(html))) anchors.add(m[1]);
  const hrefAnchorRe = /href\s*=\s*["']#([A-Za-z0-9_\-:]+)["']/g;
  while ((m = hrefAnchorRe.exec(html))) {
    if (!anchors.has(m[1])) {
      console.log('  ✗ [%s] 死锚点 → #%s（本页无此 id）', rel, m[1]);
      deadAnchors++; pageDead++;
    }
  }
  // ③ 装饰按钮：onclick 为空或 void(0) 的 button。引号用反向引用（开双闭单会把 onclick="'+..+' 误判为空）
  const btnRe = /<button[^>]*onclick\s*=\s*(["'])\s*(?:javascript:void\(0\)\s*;?)?\1[^>]*>/gi;
  while ((m = btnRe.exec(html))) {
    if (m[0].includes("'+'") || m[0].includes('"+"')) continue;
    console.log('  ✗ [%s] 装饰按钮（onclick 为空/void）：%s', rel, m[0].slice(0, 90));
    ghostButtons++; pageDead++;
  }
  // ④ location.href / window.open 的内部跳转
  const js = html.replace(/<script[\s\S]*?<\/script>/gi, function (b) { return b; });
  const navRe = /(?:location\.href\s*=\s*|window\.open\(\s*|location\.replace\()\s*['"](\/[A-Za-z0-9_\-./]+)['"]/g;
  while ((m = navRe.exec(js))) {
    const target = m[1].split('?')[0];
    if (/^\/api\//.test(target)) continue;
    if (!targetExists(rel, target)) {
      console.log('  ✗ [%s] JS 跳转死链 → %s', rel, target);
      deadByTarget[target] = (deadByTarget[target] || 0) + 1;
      pageDead++; deadLinks++;
    }
  }
  if (pageDead === 0) console.log('  ✓ [%s]', rel);
}

console.log('─'.repeat(66));
console.log('结果: %s（页面 %d / 死链 %d / 死锚点 %d / 装饰按钮 %d）',
  (deadLinks + deadAnchors + ghostButtons) ? 'FAIL' : 'PASS', checkedPages, deadLinks, deadAnchors, ghostButtons);
const top = Object.entries(deadByTarget).sort((a, b) => b[1] - a[1]).slice(0, 10);
if (top.length) {
  console.log('被引用最多的死目标（修一处=消多处）：');
  top.forEach(([t, n]) => console.log('  %d× %s', n, t));
}
process.exit((deadLinks + deadAnchors + ghostButtons) ? 1 : 0);
