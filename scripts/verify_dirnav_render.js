/* verify_dirnav_render.js —— 三级目录【实渲染】回归（最小 DOM 桩，不需要浏览器/登录）
 *
 * 为什么要有它：目录是 domainnav.js 在浏览器里渲染的，抓 HTML 看不到 pill；
 * 而页面又有登录门禁，headless 抓到的会是登录页。这里用最小 DOM 桩把 domainnav.js
 * 真跑一遍，直接检查"每个页面到底渲染出几颗 pill、分成几排、第一颗是谁"。
 *
 * 校验：
 *   A. 每个域的所有页面渲染出【一排】pill（.dir-list 只有一个）
 *   B. 父页与所有子页的 pill 集合完全一致（不会进子页就被裁掉）
 *   C. 无重复 pill（同 label 出现两次）
 *   D. 无「← 返回」pill
 *   E. 当前页有一颗且仅一颗 on
 *
 * 用法：node scripts/verify_dirnav_render.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log('  PASS ' + m); };
const bad = (m) => { fail++; console.log('  FAIL ' + m); };
const assert = (c, m) => (c ? ok(m) : bad(m));

// ── 最小 DOM 桩 ───────────────────────────────────────────────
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
    getElementById: (id) => (id === 'dirnav' ? host : null), // 分区 id 一律取不到 → 分区降级为锚点链接
    addEventListener() {}, head: makeEl('head'), body: makeEl('body')
  };
  const window = {
    AppLinkSite: null,
    addEventListener() {},
    get location() { return location; }
  };
  const location = { pathname: pagePath, search: '', hash: '', href: pagePath };
  const sandbox = { window, document, location, console, history: { replaceState() {} } };

  const sm = fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8');
  new Function('window', 'console', sm)(window, console);
  const dn = fs.readFileSync(path.join(PUB, 'domainnav.js'), 'utf8');
  new Function('window', 'document', 'location', 'console', 'history', dn)(
    window, document, location, console, sandbox.history
  );
  return host;
}

function pillsOf(host) {
  const rows = host.children.filter(c => c.classList.contains('dir-list'));
  const pills = [];
  rows.forEach(r => r.children.forEach(p => pills.push(p)));
  return { rows, pills };
}

// ── 遍历所有域 ────────────────────────────────────────────────
const SITE = (function () {
  const w = {};
  new Function('window', 'console', fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8'))(w, console);
  return w.AppLinkSite;
})();

console.log('═'.repeat(64));
console.log('三级目录实渲染回归（最小 DOM 桩）');
console.log('═'.repeat(64));

SITE.DOMAINS.forEach((d) => {
  const pages = [SITE.pathOf(d.parent)].concat(d.links.map(l => SITE.pathOf(l.href)));
  if (!d.sections.length && !d.links.length) return;      // 0 三级域不渲染
  console.log('\n[' + d.key + '] ' + d.label + '  (' + pages.length + ' 页)');
  let base = null, rowCounts = new Set(), badMsg = [];
  pages.forEach((p) => {
    const host = run(p);
    const { rows, pills } = pillsOf(host);
    const labels = pills.map(x => x.label);
    rowCounts.add(rows.length);
    const key = labels.join('|');
    if (base === null) base = key;
    else if (key !== base) badMsg.push(p + ' 条目集合与其它页不一致');
    if (rows.length !== 1) badMsg.push(p + ' 渲染出 ' + rows.length + ' 排（应为 1 排）');
    const dup = labels.filter((x, i) => labels.indexOf(x) !== i);
    if (dup.length) badMsg.push(p + ' 重复 pill: ' + dup.join(','));
    if (labels.some(x => x.indexOf('←') >= 0)) badMsg.push(p + ' 仍存在返回按钮 pill');
    const on = pills.filter(x => x.classList.contains('on'));
    if (on.length !== 1) badMsg.push(p + ' 高亮 pill 数=' + on.length + '（应为 1）');
    if (p === SITE.pathOf(d.parent)) {
      console.log('   父页 ' + p + ' → ' + labels.join(' / '));
    }
  });
  const sample = pillsOf(run(SITE.pathOf(d.parent)));
  assert(badMsg.length === 0, d.label + '：' + pages.length + ' 页目录一致且均为一排'
    + (badMsg.length ? ' —— ' + badMsg.join('; ') : '（' + sample.pills.length + ' 颗 pill）'));
});

console.log('\n' + '═'.repeat(64));
console.log('结果: %d PASS / %d FAIL', pass, fail);
console.log('═'.repeat(64));
process.exit(fail ? 1 : 0);
