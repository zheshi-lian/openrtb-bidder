/* 抽牌工具页（/tool/tarot.html）内联脚本的行为验证。
 * 背景（2026-12-20）：给解读文本去掉 Markdown 星号时，一条经 shell 拼出来的补丁把正则里的反斜杠吃掉，
 * 写进文件的正则丢了反斜杠、变成了一个空注释——语法检查通过，运行时却抛「g is not defined」，线上抽牌解读直接报错。
 * 教训：只做语法编译不够，必须把文件里的真实脚本跑一遍。
 *
 * 做什么：把页面里那段真实的内联脚本放进一个最小页面环境执行，走一遍「抽牌 → 解读出现 → 牌义链接出现」
 *   和「AI 调用失败 → 显示错误、按钮恢复、不留旧链接」，并直接调用文件里的 plain()。
 * 运行：node scripts/verify_tarot_tool.js        退出码 0 = 全部通过
 * 改了 /tool/tarot.html 的脚本后必跑；它不替代真实浏览器走查（布局、广告位、分享卡不在这里）。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'tool', 'tarot.html'), 'utf8');
const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(c => !/^\s*\{/.test(c));
if (inline.length !== 1) { console.error('expected exactly 1 inline JS block, got ' + inline.length); process.exit(2); }
const code = inline[0];
const STATIC_IDS = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]));

// 最小页面环境：只有脚本在加载和抽牌时会碰到的部分
function El(id) {
  const el = {
    children: [], className: '', style: {}, textContent: '', disabled: false, value: '', parentNode: null,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    appendChild(c) { c.parentNode = el; el.children.push(c); return c; },
    insertBefore(n, ref) { n.parentNode = el; const i = el.children.indexOf(ref); if (i < 0) el.children.push(n); else el.children.splice(i, 0, n); return n; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    setAttribute(k, v) { el[k] = v; }, getAttribute(k) { return el[k]; },
    addEventListener() {}, remove() { if (el.parentNode) el.parentNode.children = el.parentNode.children.filter(x => x !== el); },
    scrollIntoView() {}, closest() { return null; },
  };
  Object.defineProperty(el, 'id', { get() { return id; }, set(v) { id = v; byId[v] = el; } });
  Object.defineProperty(el, 'innerHTML', { get() { return el._html || ''; }, set(v) { el._html = v; el.children = []; } });
  Object.defineProperty(el, 'nextSibling', { get() { const p = el.parentNode; if (!p) return null; return p.children[p.children.indexOf(el) + 1] || null; } });
  if (id) byId[id] = el;
  return el;
}
const byId = Object.create(null);
const document = {
  readyState: 'complete',
  // 标记里有的 id 才找得到；脚本运行时 createElement 再赋 id 的元素同样登记进 byId（与真实页面一致）
  getElementById(id) { return byId[id] || (STATIC_IDS.has(id) ? El(id) : null); },
  createElement() { return El(null); },
  querySelectorAll() { return []; }, querySelector() { return null; }, addEventListener() {},
};
document.body = El('body');
// #resTitle、#reading、#share 都在 #resCard 里面：打卡行插在标题后，牌义链接行插在解读旁，牌册按钮插在分享按钮前
const resCard = document.getElementById('resCard');
['resTitle', 'reading', 'share'].forEach(id => resCard.appendChild(document.getElementById(id)));
// 发到牌桌上的牌要能「翻」：doFlip 往 .sym / .nm / .pos / .front 里写内容
const table = document.getElementById('table');
table.appendChild = function (c) {
  c.parentNode = table; this.children.push(c);
  const face = El(null);
  c.querySelector = (sel) => (sel === '.front' ? El(null) : face);
  return c;
};

const tracks = [];
const nextResult = '**牌义**：这是模型给出的一段带加粗标记的解读。\n\n**建议**：找十分钟安静时间。';
const storage = Object.create(null);
const sandbox = {
  console, setTimeout, clearTimeout, setInterval, clearInterval, Date, Math, JSON, String, Array, Object, Promise, Error, RegExp,
  localStorage: { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = String(v); } },
  location: { pathname: '/tool/tarot.html' }, navigator: { userAgent: 'node' }, requestAnimationFrame: (f) => f(),
  document,
  window: {
    alTrack: (ev, props) => tracks.push([ev, props]),
    // 与 /ai-stream.js 同一约定：返回 Promise，先吐一段，再给最终结果
    aiToolStream: (body, cb) => { setTimeout(() => { cb.onDelta('**牌义**'); cb.onDone({ result: nextResult }); }, 5); return Promise.resolve(); },
  },
  fetch: () => Promise.reject(new Error('解读服务暂时不可用')),
};
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
new vm.Script(code, { filename: 'tarot-inline.js' }).runInContext(sandbox);

const tick = (ms) => new Promise(r => setTimeout(r, ms));
const checks = {};
(async () => {
  const go = document.getElementById('go');
  if (typeof go.onclick !== 'function') throw new Error('抽牌按钮没有挂上处理函数——内联脚本没有执行完');

  // ① 正常抽牌（流式通道）
  go.onclick();
  await tick(700); await tick(60);
  const reading = document.getElementById('reading').textContent;
  const row = document.getElementById('cardLinks');
  const links = row ? row.innerHTML : '';
  checks['解读正常显示'] = reading.length > 0 && !/正在解读/.test(reading);
  checks['解读里没有 Markdown 星号'] = !/\*/.test(reading);
  checks['解读旁出现牌义详解链接'] = /牌义详解/.test(links) && /href="\/guide\/tarot\/[a-z]+\.html\?utm_source=tool/.test(links);
  checks['链接行在结果卡内、紧随解读之后'] = !!row && row.parentNode === document.getElementById('resCard') && document.getElementById('reading').nextSibling === row;
  checks['链接指向的正是抽到的那张牌'] = new RegExp('href="/guide/tarot/([a-z]+)\\.html').exec(links) !== null
    && /data-card="([^"]+)"/.exec(links) !== null && links.includes(document.getElementById('resTitle').textContent.replace('今日牌 · ', '').replace(/（逆位）/, '') + '牌义详解');
  checks['埋点 generate_success'] = tracks.some(t => t[0] === 'generate_success');
  checks['没有 generate_fail'] = !tracks.some(t => t[0] === 'generate_fail');

  // ② AI 调用失败（无流式、fetch 被拒）：显示错误、按钮恢复、不留上一抽的链接
  sandbox.window.aiToolStream = undefined;
  go.onclick();
  await tick(700); await tick(60);
  checks['AI 失败时显示错误信息'] = /暂时不可用/.test(document.getElementById('reading').textContent);
  checks['失败后按钮恢复可点'] = go.disabled === false;
  checks['失败后不留上一抽的牌义链接'] = !/牌义详解/.test(row.innerHTML);
  checks['埋点 generate_fail'] = tracks.some(t => t[0] === 'generate_fail');

  // ③ 页面标记：牌义速查 22 条、三牌阵读法入口
  const sheet = html.slice(html.indexOf('<div class="cheatsheet">'), html.indexOf('</div>', html.indexOf('<div class="cheatsheet">')));
  checks['牌义速查有 22 条链接'] = (sheet.match(/<a href="\/guide\/tarot\/[a-z]+\.html"/g) || []).length === 22;
  checks['有三牌阵读法页入口'] = html.includes('/guide/tarot/spreads/three-card.html');

  // ④ 直接执行文件里的 plain()（不是另抄一份）
  const m = code.match(/function plain\(t\) \{[^\n]*\}/);
  const plain = new Function('return (' + m[0].replace('function plain', 'function') + ')')();
  checks['plain() 去掉成对星号'] = plain('**牌义**：a **b**') === '牌义：a b';

  let bad = 0;
  for (const [k, ok] of Object.entries(checks)) { console.log((ok ? 'PASS ' : 'FAIL ') + k); if (!ok) bad++; }
  console.log('解读开头：' + JSON.stringify(reading.slice(0, 30)));
  console.log('链接行  ：' + JSON.stringify(links.replace(/<[^>]+>/g, '').slice(0, 60)));
  process.exit(bad ? 1 : 0);
})().catch(e => { console.error('ERROR', (e && e.stack) || e); process.exit(2); });
