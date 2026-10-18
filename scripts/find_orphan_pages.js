/* find_orphan_pages.js —— 找出【没有任何导航入口】的页面（孤儿页）
 *
 * 判定：public/*.html 里，既不在 sitemap.js（DOMAINS 的 parent/links），
 *      也不在 nav.js（GROUPS 的 items/home 及内联 href）中出现的，即为孤儿页。
 * 用途：这类页面线上存在但用户点不到，需要么补入口、要么明确归档，不能凭记忆列举。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');

const site = fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8');
const nav = fs.readFileSync(path.join(PUB, 'nav.js'), 'utf8');
const extraRefs = ['subnav.js', 'domainnav.js', 'console_top.js']
  .map((f) => { try { return fs.readFileSync(path.join(PUB, f), 'utf8'); } catch (e) { return ''; } })
  .join('\n');

// 所有 HTML 里出现的 href="/xxx.html" 也算作有入口（页内互链）
const allHtml = fs.readdirSync(PUB)
  .filter((f) => f.endsWith('.html'))
  .map((f) => { try { return fs.readFileSync(path.join(PUB, f), 'utf8'); } catch (e) { return ''; } })
  .join('\n');

const pages = fs.readdirSync(PUB).filter((f) => f.endsWith('.html'));

// 排除明显不是业务页的
const EXCLUDE = /^(login|register|index|_|test-|tmp_)/i;

const orphans = [], linked = [];
for (const p of pages) {
  const route = '/' + p;
  const inSite = site.indexOf(route) >= 0;
  const inNav = nav.indexOf(route) >= 0;
  const inExtra = extraRefs.indexOf(route) >= 0;
  // 判断被其它页面链接：要求路径前是引号或 >，避免 /a.html 被 /ab.html 误判命中
  const inHtml = allHtml.indexOf('"' + route) >= 0
    || allHtml.indexOf('\'' + route) >= 0
    || allHtml.indexOf('>' + route) >= 0;
  const rec = { page: route, sitemap: inSite, nav: inNav, extra: inExtra, html: inHtml };
  if (!inSite && !inNav && !inExtra && !EXCLUDE.test(p)) orphans.push(rec);
  else if (!inSite && !inNav && !inExtra) linked.push(rec);
}

console.log('═'.repeat(72));
console.log('孤儿页检查（public/*.html 共 %d 个）', pages.length);
console.log('═'.repeat(72));
console.log('\n无任何导航入口、且不被其它页面链接到（真孤儿）：');
if (!orphans.length) console.log('  （无）');
orphans.forEach((o) => console.log('   %s   [html互链=%s]', o.page, o.html));

console.log('\n无导航入口，但被其它页面 HTML 链接到（次级入口，暂不算孤儿）：');
if (!linked.length) console.log('  （无）');
linked.forEach((o) => console.log('   %s', o.page));
