/**
 * 广告点击链路回归（Node + 最小 DOM 桩，真跑 public/pub_sdk.js，不是副本）
 *
 * 为什么必须有这个脚本：
 *   广告被装进 sandbox iframe 渲染，iframe 内的点击【不会冒泡到父文档】。
 *   历史实现里 clickHandler 只是赋值到 slot 上、从未绑定任何事件 → 点了没反应、
 *   /ssp/click 不打、CTR 恒为 0，而且线上看不出任何报错。这类"静默失效"
 *   只能靠在 Node 里真跑 SDK 才能断言，抓 HTML 或跑 HTTP 回归都测不到。
 *
 * 用法：node scripts/verify_sdk_click.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let PASS = 0, FAIL = 0;
function check(c, msg, extra) {
  if (c) { PASS++; console.log('  PASS ' + msg); }
  else { FAIL++; console.log('  FAIL ' + msg + (extra ? '  ← ' + extra : '')); }
}

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'pub_sdk.js'), 'utf8');
const LANDING = 'https://dellai.xyz/tool/astrology.html';
const IMPID = 'imp-verify-1';

function makeSandbox() {
  const beacons = [];          // 记录 Image().src（SDK 的 beacon 兜底）
  const opens = [];            // 记录 window.open
  const msgHandlers = [];      // 记录 window.addEventListener('message')
  const iframes = [];
  let elSeq = 0;

  function makeEl(tag) {
    const el = {
      tagName: String(tag || '').toUpperCase(), _id: ++elSeq, children: [], attrs: {}, style: {},
      innerHTML: '', textContent: '', className: '',
      _listeners: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k]; },
      appendChild(c) { this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter(x => x !== c); return c; },
      addEventListener(t, fn) { (this._listeners[t] = this._listeners[t] || []).push(fn); },
      removeEventListener(t, fn) { if (this._listeners[t]) this._listeners[t] = this._listeners[t].filter(f => f !== fn); },
      dispatch(t, ev) { (this._listeners[t] || []).forEach(f => f(ev || {})); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 320, height: 100 }; },
      closest() { return null; },
      focus() {}, blur() {}, remove() {},
    };
    if (String(tag).toLowerCase() === 'iframe') {
      el.contentWindow = { _iframe: el };
      el.sandbox = '';
      el.srcdoc = '';
      iframes.push(el);
    }
    return el;
  }

  const documentEl = makeEl('html');
  const body = makeEl('body');
  const head = makeEl('head');
  const slotEl = makeEl('div');
  slotEl.id = 'ad-slot-1';

  const win = {
    document: {
      documentElement: documentEl, body: body, head: head,
      createElement: makeEl,
      getElementById: (id) => (id === 'ad-slot-1' ? slotEl : null),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}, removeEventListener() {},
      visibilityState: 'visible',
      createElementNS: makeEl,
    },
    navigator: { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/126', language: 'zh-CN', platform: 'Win32', sendBeacon: () => false },
    location: { href: 'https://dellai.xyz/astro/', hostname: 'dellai.xyz', host: 'dellai.xyz', origin: 'https://dellai.xyz', protocol: 'https:', search: '', pathname: '/astro/' },
    screen: { width: 1920, height: 1080 },
    innerWidth: 1280, innerHeight: 800,
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout: (f, t) => setTimeout(f, 0), clearTimeout, setInterval: () => 0, clearInterval,
    console,
    Image: function () { const o = {}; Object.defineProperty(o, 'src', { set(v) { beacons.push(v); }, get() { return ''; } }); return o; },
    open: (u) => { opens.push(u); return { focus() {}, close() {} }; },
    addEventListener: (t, fn) => { if (t === 'message') msgHandlers.push(fn); },
    removeEventListener: (t, fn) => { if (t === 'message') { const i = msgHandlers.indexOf(fn); if (i >= 0) msgHandlers.splice(i, 1); } },
    URL, URLSearchParams, Math, Date, JSON, Object, Array, String, Number, Boolean, Error, Promise, RegExp, isNaN, parseInt, parseFloat,
    performance: { now: () => Date.now() },
    encodeURIComponent, decodeURIComponent, setTimeout,
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;
  win.fetch = (url, opt) => {
    const body = JSON.parse((opt && opt.body) || '{}');
    const impid = (((body.imp || [])[0] || {}).id) || IMPID;
    return Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve({
        id: body.id, cur: 'CNY',
        seatbid: [{
          seat: 'zhuque-dsp',
          bid: [{
            id: 'bid1', impid, price: 6050000,
            adm: '<div style="padding:14px"><b>标题</b><div style="margin-top:8px"><span style="background:#3b82f6;color:#fff;padding:5px 14px">Show Me My Future</span></div></div>',
            crid: '24', cid: '7',
            ext: { cid: 7, advertiser: '星座', landing: LANDING, adm_type: 'html', ad_format: 'native' },
          }],
        }],
      }),
      text: () => Promise.resolve('{}'),
    });
  };
  return { win, beacons, opens, msgHandlers, iframes, slotEl };
}

(async () => {
  console.log('\n[A] 加载 pub_sdk 并渲染一次原生广告');
  const sb = makeSandbox();
  vm.createContext(sb.win);
  vm.runInContext(SRC, sb.win, { filename: 'pub_sdk.js' });
  check(!!sb.win.平台, 'SDK 挂到 window.平台（导出 createRewardedAd/defineSlot/refresh）');

  sb.win.平台.cmd = sb.win.平台.cmd || [];
  sb.win.平台.configure({ endpoint: 'https://dellai.xyz', landingAllow: ['dellai.xyz'] });
  sb.win.平台.defineSlot(sb.slotEl, { adUnit: 'au_test_native_001', format: 'native', floor: 0 });
  await sb.win.平台.refresh();
  await new Promise(r => setTimeout(r, 120));

  const frame = sb.iframes[0];
  check(!!frame, '渲染出沙箱 iframe');
  check(String(frame && frame.srcdoc).indexOf('__lkClick') >= 0, 'iframe 内注入了点击桥（__lkClick）');
  check(String(frame && frame.srcdoc).indexOf('preventDefault') >= 0, '点击桥会阻止创意在 iframe 内自行跳转');
  check(sb.msgHandlers.length > 0, '父页面已挂 message 监听（' + sb.msgHandlers.length + ' 个）');

  console.log('\n[B] 模拟用户在广告内点击（无自带链接）');
  const before = sb.beacons.length;
  sb.msgHandlers.forEach(h => h({ data: { __lkClick: 1, href: '' }, source: frame.contentWindow }));
  await new Promise(r => setTimeout(r, 60));
  const clickBeacon = sb.beacons.slice(before).filter(u => u.indexOf('/ssp/click') >= 0);
  check(clickBeacon.length === 1, '点击发出且仅发出一次 /ssp/click', '实际 ' + clickBeacon.length + ' 次');
  check(clickBeacon.length && /[?&]imp=[^&]+/.test(clickBeacon[0]), 'click 带 impid（可归因到本次曝光）', clickBeacon[0]);
  check(sb.opens.length === 1 && String(sb.opens[0]).indexOf(LANDING) >= 0, '打开落地页 ext.landing', String(sb.opens[0]));

  console.log('\n[C] 创意自带 <a href> 时以创意链接优先');
  const sb2 = makeSandbox();
  vm.createContext(sb2.win);
  vm.runInContext(SRC, sb2.win, { filename: 'pub_sdk.js' });
  sb2.win.平台.configure({ endpoint: 'https://dellai.xyz', landingAllow: ['dellai.xyz'] });
  sb2.win.平台.defineSlot(sb2.slotEl, { adUnit: 'au_test_native_001', format: 'native', floor: 0 });
  await sb2.win.平台.refresh();
  await new Promise(r => setTimeout(r, 120));
  const f2 = sb2.iframes[0];
  const n2 = sb2.beacons.length;
  sb2.msgHandlers.forEach(h => h({ data: { __lkClick: 1, href: 'https://dellai.xyz/landing-x' }, source: f2.contentWindow }));
  await new Promise(r => setTimeout(r, 60));
  check(sb2.beacons.slice(n2).filter(u => u.indexOf('/ssp/click') >= 0).length === 1, '创意链接点击也计数');
  check(String(sb2.opens[0]).indexOf('/landing-x') >= 0, '跳创意自带链接（优先于 ext.landing）', String(sb2.opens[0]));

  console.log('\n[D] 重渲染不重复计数（同一个 slot 再刷一次）');
  await sb.win.平台.refresh();
  await new Promise(r => setTimeout(r, 120));
  check(sb.msgHandlers.length === 1, '重渲染后 message 监听仍只有 1 个（旧监听已摘除）', '实际 ' + sb.msgHandlers.length);

  console.log('\n[E] 折叠（no_fill）后再次填充必须恢复显示');
  const sb3 = makeSandbox();
  vm.createContext(sb3.win);
  vm.runInContext(SRC, sb3.win, { filename: 'pub_sdk.js' });
  sb3.win.平台.configure({ endpoint: 'https://dellai.xyz', landingAllow: ['dellai.xyz'] });
  sb3.win.平台.defineSlot(sb3.slotEl, { adUnit: 'au_test_reveal_001', format: 'banner', floor: 0 });
  // 第一次：整场 no-bid → collapse 把槽位 display:none
  sb3.win.fetch = () => Promise.resolve({
    ok: true, status: 200,
    json: () => Promise.resolve({ id: 'nofill', seatbid: [] }),
    text: () => Promise.resolve('{}'),
  });
  await sb3.win.平台.refresh();
  await new Promise(r => setTimeout(r, 80));
  check(sb3.slotEl.style.display === 'none', 'no_fill 时槽位被折叠（display:none）', 'display=' + sb3.slotEl.style.display);
  // 第二次：有填充 → 必须把折叠留下的 display:none 恢复
  sb3.win.fetch = (url, opt) => {
    const body = JSON.parse((opt && opt.body) || '{}');
    const impid = (((body.imp || [])[0] || {}).id) || IMPID;
    return Promise.resolve({
      ok: true, status: 200,
      json: () => Promise.resolve({ id: body.id, cur: 'CNY', seatbid: [{ seat: 'zhuque-dsp', bid: [{
        id: 'bid2', impid, price: 5000000,
        adm: '<div style="padding:10px">恢复渲染</div>',
        crid: '25', cid: '8',
        ext: { cid: 8, advertiser: '星座', landing: LANDING, adm_type: 'html', ad_format: 'banner' },
      }] }] }),
      text: () => Promise.resolve('{}'),
    });
  };
  await sb3.win.平台.refresh();
  await new Promise(r => setTimeout(r, 150));
  check(sb3.slotEl.style.display !== 'none', '再次填充后槽位恢复显示（折叠只是临时状态）', 'display=' + sb3.slotEl.style.display);
  // 创意装在 sandbox iframe 里（srcdoc），不是 slot 的 innerHTML —— 两边都看一下，防止断言写死实现细节
  const revealedFrame = sb3.iframes[sb3.iframes.length - 1];
  const rendered = String(revealedFrame && revealedFrame.srcdoc) + String(sb3.slotEl.innerHTML);
  check(rendered.indexOf('恢复渲染') >= 0, '恢复后真的渲染了新创意（不是空盒子）', rendered.slice(0, 80));

  console.log('\n=== 结果：' + PASS + ' PASS / ' + FAIL + ' FAIL ===');
  process.exit(FAIL ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
