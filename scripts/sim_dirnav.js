// 用最小 DOM shim 跑一遍 domainnav.js 的真实代码，验证"目录到底渲染出几颗 pill"。
// 用途：用户报「目录里只显示 2 个」时，不靠猜——直接执行渲染逻辑数节点。
// 用法：node scripts/sim_dirnav.js /adv-report.html [/analytics.html ...]
const path = require('path');

function El(tag) {
  this.tag = tag; this.children = []; this._cls = []; this.attrs = {};
  this.style = {}; this._html = ''; this._text = ''; this.href = ''; this.title = '';
  this.classList = {
    add: (c) => { if (this._cls.indexOf(c) < 0) this._cls.push(c); },
    contains: (c) => this._cls.indexOf(c) >= 0,
    toggle: (c, on) => { const i = this._cls.indexOf(c); if (on) { if (i < 0) this._cls.push(c); } else if (i >= 0) this._cls.splice(i, 1); }
  };
}
El.prototype.appendChild = function (c) { this.children.push(c); return c; };
El.prototype.setAttribute = function (k, v) { this.attrs[k] = v; };
El.prototype.addEventListener = function () {};
El.prototype.closest = function () { return null; };
Object.defineProperty(El.prototype, 'innerHTML', {
  get() { return this._html; },
  set(v) { this._html = v; if (v === '') this.children = []; }
});
Object.defineProperty(El.prototype, 'textContent', {
  get() { return this._text; },
  set(v) { this._text = v; }
});
function labelOf(el) {
  if (el._text) return el._text;
  return el._html.replace(/<[^>]*>/g, '') || '(空)';
}

function run(pagePath) {
  const host = new El('div'); host.id = 'dirnav';
  const doc = {
    readyState: 'complete',
    getElementById: (id) => (id === 'dirnav' ? host : null),
    createElement: (t) => new El(t),
    addEventListener: () => {},
    body: new El('body'),
    head: new El('head')
  };
  const loc = { pathname: pagePath, search: '', hash: '', origin: 'http://x' };
  global.window = { addEventListener: () => {}, location: loc };
  global.document = doc;
  global.location = loc;
  global.navigator = { userAgent: 'node' };

  // 每次重新加载，避免 require 缓存
  delete require.cache[path.join(__dirname, '..', 'public', 'sitemap.js')];
  delete require.cache[path.join(__dirname, '..', 'public', 'domainnav.js')];
  require(path.join(__dirname, '..', 'public', 'sitemap.js'));
  require(path.join(__dirname, '..', 'public', 'domainnav.js'));

  const rows = host.children;
  console.log(pagePath + ' → #dirnav 子行数 ' + rows.length);
  rows.forEach((r, i) => {
    const cls = r._cls.join(' ');
    console.log('  行' + (i + 1) + ' [' + (cls || r.tag) + '] ' + r.children.length + ' 颗: ' +
      r.children.map(labelOf).join(' / '));
  });
  const total = rows.reduce((n, r) => n + r.children.length, 0);
  console.log('  合计 ' + total + ' 颗 pill');
  return total;
}

const pages = process.argv.slice(2);
if (!pages.length) { console.log('用法：node scripts/sim_dirnav.js /adv-report.html'); process.exit(0); }
pages.forEach(run);
