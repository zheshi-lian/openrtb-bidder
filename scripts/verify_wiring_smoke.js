#!/usr/bin/env node
/* verify_wiring_smoke.js —— 页面级接线冒烟（2026-10-27）
 *
 * 为什么要有它：孤儿端点分诊冲刺接线后，外部走查发现 6 条阻断缺陷，其中最贵的一条是
 * 「函数写进 boot() 的 try{} 块内 → 内联 onclick 在全局解析不到 → 整个功能是死的」。
 * node --check 和 check_inline_js 都查不出来（语法是对的，作用域是错的）。
 *
 * 检查什么（纯静态 + vm 提升，不需要真浏览器）：
 *   ① 内联事件处理器（onclick/onchange/onsubmit/oninput）引用的函数名，
 *      在页面内联脚本执行后的全局上下文里必须存在（vm 逐块执行，函数声明会提升）；
 *   ② 内联脚本 getElementById 引用的 id 必须出现在静态 HTML 或页面动态 innerHTML 模板里。
 *
 * 怎么跑：node scripts/verify_wiring_smoke.js        （发现缺陷退出码 1）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const IGNORE_FN = new Set(['window', 'document', 'console', 'localStorage', 'sessionStorage',
  'fetch', 'location', 'navigator', 'event', 'this', 'alert', 'confirm', 'prompt', 'history',
  // JS 关键字：oninput="if(...)" 这类以语句开头的内联处理器不是函数调用
  'if', 'for', 'while', 'switch', 'return', 'new', 'typeof', 'delete', 'void', 'do', 'else', 'in', 'of']);
let pass = 0, fail = 0, warn = 0;

function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

/* vm 上下文的最小 DOM/浏览器桩：脚本顶层语句允许抛错（声明已提升），不追求行为正确 */
function makeContext() {
  const el = () => ({
    style: {}, classList: { add() {}, remove() {}, toggle() {} }, dataset: {},
    textContent: '', innerHTML: '', value: '', checked: false, disabled: false,
    querySelector: () => el(), querySelectorAll: () => [],
    appendChild() {}, addEventListener() {}, removeEventListener() {},
    setAttribute() {}, getAttribute: () => null, remove() {}, focus() {}, click() {},
    insertAdjacentHTML() {}, closest: () => null, parentNode: null, nextSibling: null,
  });
  const ctx = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    document: {
      getElementById: () => el(),
      querySelector: () => el(),
      querySelectorAll: () => [],
      createElement: () => el(),
      addEventListener() {}, removeEventListener() {},
      body: el(), documentElement: el(), hidden: false, cookie: '',
      title: '',
    },
    window: null, localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: () => new Promise(() => {}),   // 永不 resolve：await 挂起也不影响同步期声明提升
    navigator: { userAgent: 'smoke', clipboard: null },
    location: { href: '', origin: '', pathname: '/', search: '', hash: '', replace() {}, reload() {} },
    history: { pushState() {}, replaceState() {} },
    alert() {}, confirm: () => false, prompt: () => null,
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    requestAnimationFrame: () => 0, AbortController: class { constructor() { this.signal = null; } abort() {} },
    Headers: class {}, URLSearchParams: URLSearchParams, URL: URL, FormData: class {},
    crypto: { randomBytes: () => ({ toString: () => 'smoke' }) },
    performance: { now: () => 0 },
    JSON, Math, Date, Number, String, Boolean, Array, Object, Promise, RegExp, Error, encodeURIComponent, decodeURIComponent,
    parseInt, parseFloat, isNaN, isFinite, Set, Map, Symbol, BigInt,
  };
  ctx.window = ctx; ctx.globalThis = ctx; ctx.self = ctx;
  return vm.createContext(ctx);
}

function extractBlocks(html) {
  const blocks = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) blocks.push(m[1]);
  return blocks;
}

function handlerFns(html) {
  const out = new Map();   // name -> 首个出现位置描述
  const re = /\bon(?:click|change|submit|input|load|error|keydown|keyup)\s*=\s*["']([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(html))) if (!out.has(m[1])) out.set(m[1], 'on' + m[0].slice(0, m[0].indexOf('(')) + ' @offset ' + m.index);
  return out;
}

function referencedIds(html) {
  const ids = new Set();
  const blocks = extractBlocks(html).join('\n');
  const re = /getElementById\(\s*['"]([A-Za-z0-9_\-:]+)['"]\s*\)/g;
  let m;
  while ((m = re.exec(blocks))) ids.add(m[1]);
  return ids;
}

function checkPage(file) {
  const rel = path.relative(PUB, file);
  const html = fs.readFileSync(file, 'utf8');
  const blocks = extractBlocks(html);
  if (!blocks.length) return;
  const ctx = makeContext();
  let evalErr = 0;
  for (const code of blocks) {
    try { vm.runInContext(code, ctx, { timeout: 2000 }); } catch (e) { evalErr++; }
  }
  let pageFail = 0;
  // ① 内联处理器引用的函数必须已落到全局（高置信，计入 FAIL）
  for (const [name, where] of handlerFns(html)) {
    if (IGNORE_FN.has(name)) continue;
    if (ctx[name] === undefined) {
      // 可执行的修正提示：函数往往只是被收进了命名空间（如 window.Growth），onclick 没跟着改
      const ns = ['Growth', 'UI', 'Auth', 'PubKit'].filter(function (k) { return ctx[k] && typeof ctx[k][name] === 'function'; });
      console.log('  ✗ [%s] 内联事件引用的 %s() 不在全局作用域（%s）——点了就是 ReferenceError%s',
        rel, name, where, ns.length ? ('；注意 ' + ns.join('/') + '.' + name + ' 存在，onclick 应改调带命名空间的版本') : '');
      pageFail++;
    }
  }
  // ② getElementById 引用的 id（低置信：动态拼接 id 静态查不到，只告警不计 FAIL）
  const haystack = html.replace(/<script[\s\S]*?<\/script>/gi, '') + blocks.join('\n');
  for (const id of referencedIds(html)) {
    if (!new RegExp('id=["\']' + id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '["\']').test(haystack)) {
      console.log('  ⚠ [%s] 脚本 getElementById(\'%s\') 静态 HTML/模板串未命中（可能动态拼接，人工确认）', rel, id);
      warn++;
    }
  }
  if (pageFail) fail += pageFail; else { pass++; console.log('  ✓ [%s]（内联脚本 %d 块，执行异常 %d 次属桩环境正常）', rel, blocks.length, evalErr); }
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'vendor' && e.name !== 'node_modules') walk(p, out); }
    else if (/\.html$/.test(e.name) && !/改前备份|_backup/.test(e.name)) out.push(p);
  }
}

console.log('═'.repeat(66));
console.log('页面接线冒烟（内联 onclick 全局可解析 + 引用 id 存在）');
console.log('═'.repeat(66));
const pages = [];
walk(PUB, pages);
pages.sort().forEach(checkPage);
console.log('─'.repeat(66));
console.log('结果: %s（干净页 %d / 缺陷 %d / 告警 %d）', fail ? 'FAIL' : 'PASS', pass, fail, warn);
process.exit(fail ? 1 : 0);
