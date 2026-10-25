/**
 * probe_kernel_deps.js —— 引擎内核拆分前的依赖侦察（只读，不落盘）
 * ------------------------------------------------------------------
 * 用法：node scripts/probe_kernel_deps.js [起始行] [结束行]
 *
 * 目的：把 scoreOwnDemand（736 行）搬出 server.js 之前，先算出它到底引用了哪些
 * 【在 server.js 顶层声明】的标识符。肉眼看 736 行必漏，漏一个就是 ReferenceError，
 * 而这是竞价热路径 —— 漏了不是报错，是整站 no-bid。
 *
 * 做法：
 *   ① 提取函数体源码；
 *   ② 剔除注释与字符串字面量（避免把注释里的词当成标识符）；
 *   ③ 剔除函数体内自己声明的局部变量/参数/catch 绑定；
 *   ④ 剩下的标识符 ∩ server.js 顶层声明 = 需要注入的依赖清单。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'server.js');
const lines = fs.readFileSync(SRC, 'utf8').split(/\r?\n/);

const a = Number(process.argv[2] || 2945);
const b = Number(process.argv[3] || 3680);
const body = lines.slice(a - 1, b);

// ── ① 去注释 + 去字符串字面量（保留结构，长度不变，便于定位） ──
function strip(src) {
  let out = '';
  let i = 0, n = src.length;
  let mode = null; // null | '//' | '/*' | "'" | '"' | '`'
  while (i < n) {
    const c = src[i], c2 = src[i + 1];
    if (mode === null) {
      if (c === '/' && c2 === '/') { mode = '//'; i += 2; continue; }
      if (c === '/' && c2 === '*') { mode = '/*'; i += 2; continue; }
      if (c === "'" || c === '"' || c === '`') { mode = c; out += ' '; i++; continue; }
      out += c; i++; continue;
    }
    if (mode === '//') { if (c === '\n') { mode = null; out += '\n'; } i++; continue; }
    if (mode === '/*') { if (c === '*' && c2 === '/') { mode = null; i += 2; continue; } i++; continue; }
    // 字符串
    if (c === '\\') { i += 2; continue; }
    if (c === mode) { mode = null; i++; continue; }
    i++;
  }
  return out;
}
const code = strip(body.join('\n'));

// ── ② 函数体内自己声明的名字（含参数、catch 绑定、解构、for-of 变量） ──
const local = new Set();
const declRe = /\b(?:const|let|var|function|async\s+function|class)\s+([A-Za-z_$][\w$]*)/g;
let m;
while ((m = declRe.exec(code))) local.add(m[1]);
// 解构声明 const {a, b} = / const [a, b] =
const destrRe = /\b(?:const|let|var)\s*[{[]([^}\]]*)[}\]]/g;
while ((m = destrRe.exec(code))) {
  m[1].split(',').forEach(s => {
    const nm = s.split(':').pop().split('=')[0].trim();
    if (/^[A-Za-z_$][\w$]*$/.test(nm)) local.add(nm);
  });
}
// catch (e)
const catchRe = /catch\s*\(\s*([A-Za-z_$][\w$]*)\s*\)/g;
while ((m = catchRe.exec(code))) local.add(m[1]);
// 参数：scoreOwnDemand(brArg, opts = {})
const head = code.slice(0, code.indexOf('{'));
(head.replace(/[()]/g, ' ').split(/[\s,=]+/)).forEach(s => { if (/^[A-Za-z_$][\w$]*$/.test(s)) local.add(s); });

// ── ③ server.js 全量声明（不限顶格）──
// 之所以不只看顶格：漏一个依赖 = 竞价热路径 ReferenceError = 整站 no-bid，
// 而多注入一个只是多传一个 undefined（会被函数体内的同名局部声明遮蔽，无害）。
// 所以这里刻意"宁滥勿缺"。
const top = new Set();
lines.forEach(l => {
  let mm;
  if ((mm = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(l))) top.add(mm[1]);
  if ((mm = /^\s*(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/.exec(l))) top.add(mm[1]);
  if ((mm = /^\s*class\s+([A-Za-z_$][\w$]*)/.exec(l))) top.add(mm[1]);
});

// ── ④ 函数体里出现、且是顶层声明、且不是局部声明 → 需要注入 ──
const used = new Set();
const idRe = /\b([A-Za-z_$][\w$]*)\b/g;
let k;
while ((k = idRe.exec(code))) used.add(k[1]);

const need = [...used].filter(x => top.has(x) && !local.has(x)).sort();
console.log('函数体行数: %d（server.js %d..%d）', body.length, a, b);
console.log('顶层声明总数: %d', top.size);
console.log('\n需要注入的依赖（%d 个）:', need.length);
need.forEach(x => console.log('  ' + x));

// 额外提示：哪些是 let（可变，需要按引用/回调共享）
const letTop = new Set();
lines.forEach(l => { const mm = /^let\s+([A-Za-z_$][\w$]*)/.exec(l); if (mm) letTop.add(mm[1]); });
const mutable = need.filter(x => letTop.has(x));
console.log('\n⚠ 其中 let（可变，需按引用或回调共享，不能复制值）: %s', mutable.length ? mutable.join(', ') : '(无)');
