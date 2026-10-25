/* dbg_dirnav_page.js —— 打印单个页面在【最小 DOM 桩】下渲染出的三级目录 pill 与高亮数
 *
 * 用途：验证"某个页面到底渲染出几颗 pill、哪几颗是 on"。
 *   目录是 domainnav.js 在浏览器里渲染的，抓 HTML 看不到；页面又有登录门禁，
 *   headless 抓到的只会是登录页。所以在 Node 里把 domainnav.js 真跑一遍。
 *
 * 用法：node scripts/dbg_dirnav_page.js /activity_admin.html [/another.html ...]
 * 输出：每页的 pill 列表（[on] 标记高亮）、on 数量、所在域。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');

function makeEl(tag) {
  const el = {
    tagName: String(tag || '').toUpperCase(),
    className: '', id: '', href: '', textContent: '', innerHTML: '', title: '', type: '',
    style: {}, children: [], attrs: {},
    classList: {
      add(c) { if (!el.className.split(/\s+/).includes(c)) el.className = (el.className + ' ' + c).trim(); },
      remove(c) { el.className = el.className.split(/\s+/).filter(x => x !== c).join(' '); },
      contains(c) { return el.className.split(/\s+/).includes(c); },
      toggle(c, on) { on ? this.add(c) : this.remove(c); }
    },
    appendChild(c) { el.children.push(c); c.parentNode = el; return c; },
    insertBefore(c) { el.children.unshift(c); return c; },
    removeChild(c) { el.children = el.children.filter(x => x !== c); return c; },
    setAttribute(k, v) { el.attrs[k] = v; },
    getAttribute(k) { return el.attrs[k]; },
    addEventListener() {}, closest() { return null; },
    querySelector() { return null; }, querySelectorAll() { return []; }
  };
  Object.defineProperty(el, 'label', { get() { return el.textContent || String(el.innerHTML || '').replace(/<[^>]*>/g, ''); } });
  return el;
}

function run(pagePath) {
  const host = makeEl('div');
  host.id = 'dirnav'; host.className = 'panel dirnav';
  const parentOf = makeEl('div'); parentOf.appendChild(host);
  const document = {
    readyState: 'complete',
    createElement: makeEl,
    getElementById: (id) => (id === 'dirnav' ? host : null),
    addEventListener() {}, head: makeEl('head'), body: makeEl('body')
  };
  const window = { AppLinkSite: null, addEventListener() {}, get location() { return location; } };
  const location = { pathname: pagePath, search: '', hash: '', href: pagePath };
  const sandbox = { window, document, location, console, history: { replaceState() {} } };
  new Function('window', 'console', fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8'))(window, console);
  new Function('window', 'document', 'location', 'console', 'history',
    fs.readFileSync(path.join(PUB, 'domainnav.js'), 'utf8'))(
    window, document, location, console, sandbox.history);
  return host;
}

const SITE = (function () {
  const w = {};
  new Function('window', 'console', fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8'))(w, console);
  return w.AppLinkSite;
})();

const pages = process.argv.slice(2);
if (!pages.length) {
  console.log('用法: node scripts/dbg_dirnav_page.js /xxx.html [/yyy.html ...]');
  process.exit(0);
}

pages.forEach((p) => {
  const host = run(p);
  const rows = host.children.filter(c => c.classList.contains('dir-list'));
  const pills = [];
  rows.forEach(r => r.children.forEach(x => pills.push(x)));
  const on = pills.filter(x => x.classList.contains('on'));
  const d = SITE.domainOf(p);
  console.log('\n' + p + '   域=' + (d ? d.key + ' / ' + d.label : '（无）') + '  排数=' + rows.length);
  console.log('  pill(' + pills.length + '): ' + pills.map(x => (x.classList.contains('on') ? '★' : '') + x.label).join(' | '));
  console.log('  高亮数=' + on.length + (on.length ? ' → ' + on.map(x => x.label).join(', ') : ''));
});
process.exit(0);
