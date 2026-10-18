/* verify_nav_ssot.js —— 全站导航目录（一二三级）一致性回归
 *
 * 校验内容：
 *   A. sitemap.js 数据自洽：
 *      · 域 key 唯一
 *      · 同一页面不跨域重复归属（页面只能属于一个域，否则三级目录会渲染两套）
 *      · role 合法（admin / advertiser / publisher）
 *      · links 的 href 不重复
 *   B. 每个三级页（有 links 的域的 parent + 其 links）：
 *      · HTTP 200
 *      · 引入了 sitemap.js，且排在 nav.js / console_top.js / domainnav.js 之前
 *        （三者执行时要读 window.AppLinkSite，顺序错了目录就整条消失）
 *      · 引入了 domainnav.js（否则进入该页看不到三级目录 —— 此前 waterfall/adv-media 的事故）
 *   C. 无双顶栏：同一页面不同时引入 nav.js 与 console_top.js
 *
 * 用法：node scripts/verify_nav_ssot.js [baseUrl]  默认 http://127.0.0.1:8080
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const BASE = process.argv[2] || 'http://127.0.0.1:8080';
const PUB = path.join(__dirname, '..', 'public');
const VALID_ROLES = ['admin', 'advertiser', 'publisher'];

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log('  PASS ' + m); };
const bad = (m) => { fail++; console.log('  FAIL ' + m); };
const assert = (c, m) => (c ? ok(m) : bad(m));

function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', (e) => resolve({ status: 0, body: '', err: e.message }));
    req.setTimeout(15000, () => { req.destroy(); resolve({ status: 0, body: '', err: 'timeout' }); });
  });
}

// 在 Node 里跑一遍 sitemap.js（它只挂 window），拿到 DOMAINS
function loadSitemap() {
  const src = fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8');
  const sandbox = { window: {}, console };
  const fn = new Function('window', 'console', src);
  fn(sandbox.window, sandbox.console);
  return sandbox.window.AppLinkSite;
}

(async function main() {
  console.log('═'.repeat(64));
  console.log('全站导航目录一致性回归  base=' + BASE);
  console.log('═'.repeat(64));

  // ── A. 数据自洽 ────────────────────────────────────────────
  console.log('\n[A] sitemap.js 数据自洽');
  const SITE = loadSitemap();
  assert(!!SITE && Array.isArray(SITE.DOMAINS), 'sitemap.js 可加载且导出 DOMAINS');
  if (!SITE) { console.log('\n结果: FAIL (无法继续)'); process.exit(1); }

  const keys = new Set(), owner = new Map();
  let dupKey = null, dupPage = null, badRole = null, dupLink = null;

  SITE.DOMAINS.forEach((d) => {
    if (keys.has(d.key)) dupKey = d.key;
    keys.add(d.key);
    if (VALID_ROLES.indexOf(d.role) < 0) badRole = d.key + ':' + d.role;

    // 同域内 parent 与 links 首项通常是同一页（父页本身也是入口之一），不视为冲突；
    // 只有【跨不同域】重复归属才算问题 —— 那会让同一页面渲染出两套三级目录。
    const pages = new Set([SITE.pathOf(d.parent)].concat(d.links.map((l) => SITE.pathOf(l.href))));
    pages.forEach((p) => {
      if (owner.has(p) && owner.get(p) !== d.key) dupPage = p + ' (' + owner.get(p) + ' ↔ ' + d.key + ')';
      else owner.set(p, d.key);
    });
    const seen = new Set();
    d.links.forEach((l) => {
      if (seen.has(l.href)) dupLink = d.key + ':' + l.href;
      seen.add(l.href);
    });
  });

  assert(!dupKey, '域 key 唯一' + (dupKey ? ' —— 重复: ' + dupKey : ''));
  assert(!badRole, 'role 取值合法' + (badRole ? ' —— 非法: ' + badRole : ''));
  assert(!dupPage, '页面不跨域重复归属' + (dupPage ? ' —— 冲突: ' + dupPage : ''));
  assert(!dupLink, '域内 links 无重复 href' + (dupLink ? ' —— 重复: ' + dupLink : ''));

  // ── B. 三级页挂载与顺序 ────────────────────────────────────
  const NAV_RE = /<script(?![^>]*\bdefer\b)[^>]*\bsrc="(?:[^"]*\/)?(nav\.js|console_top\.js|domainnav\.js)"[^>]*>/gi;
  const threeLevel = new Set();
  SITE.DOMAINS.forEach((d) => {
    if (!d.links.length) return;
    threeLevel.add(SITE.pathOf(d.parent).replace(/^\//, ''));
    d.links.forEach((l) => threeLevel.add(SITE.pathOf(l.href).replace(/^\//, '')));
  });

  console.log('\n[B] 三级页挂载与加载顺序（共 %d 页）', threeLevel.size);
  for (const page of Array.from(threeLevel).sort()) {
    const file = path.join(PUB, page);
    if (!fs.existsSync(file)) { bad(page + ' 文件不存在'); continue; }
    const html = fs.readFileSync(file, 'utf8');

    const hasSitemap = /src="(?:[^"]*\/)?sitemap\.js"/.test(html);
    const hasDomainNav = /src="(?:[^"]*\/)?domainnav\.js"/.test(html);

    // 第一个导航脚本标签出现的位置 vs sitemap.js 的位置
    NAV_RE.lastIndex = 0;
    const firstNav = NAV_RE.exec(html);
    const navIdx = firstNav ? firstNav.index : -1;
    const smIdx = hasSitemap ? html.search(/src="(?:[^"]*\/)?sitemap\.js"/) : -1;
    const orderOk = hasSitemap && navIdx >= 0 && smIdx >= 0 && smIdx < navIdx;

    const res = await get(BASE + '/' + page);
    const allGood = res.status === 200 && hasSitemap && hasDomainNav && orderOk;
    if (allGood) ok(page);
    else bad(page + '  status=' + res.status + ' sitemap=' + hasSitemap + ' domainnav=' + hasDomainNav + ' order=' + orderOk);
  }

  // ── C. 无双顶栏 ───────────────────────────────────────────
  console.log('\n[C] 双顶栏检查');
  let dual = [];
  for (const fn of fs.readdirSync(PUB)) {
    if (!fn.endsWith('.html') || fn.includes('备份')) continue;
    const html = fs.readFileSync(path.join(PUB, fn), 'utf8');
    if (/src="(?:[^"]*\/)?nav\.js"/.test(html) && /console_top\.js/.test(html)) dual.push(fn);
  }
  assert(dual.length === 0, '无页面同时引入 nav.js 与 console_top.js' + (dual.length ? ' —— ' + dual.join(', ') : ''));

  // ── D. 控制台与官网一级对齐 ────────────────────────────────
  console.log('\n[D] 一级目录（角色面）覆盖');
  VALID_ROLES.forEach((r) => {
    const ds = SITE.domainsOfRole(r);
    assert(ds.length > 0, '角色面 ' + r + ' 有二级入口（' + ds.length + ' 个）');
  });

  console.log('\n' + '═'.repeat(64));
  console.log('结果: %d PASS / %d FAIL', pass, fail);
  console.log('═'.repeat(64));
  process.exit(fail ? 1 : 0);
})();
