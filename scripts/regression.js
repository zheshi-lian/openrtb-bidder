/* regression.js —— 一键回归（改完必跑）
 *
 * 为什么要有它（2026-10-26 三条机制的落点）：
 *   缺陷不是"没人会修"，而是"没人定期进行那几个能抓到它的检查"——
 *   脚本分散在 scripts/ 下，全靠记得住才会跑。这里把它们串成一条命令。
 *
 * 用法：
 *   node scripts/regression.js          全量（约 1 分钟）
 *   node scripts/regression.js --quick   只跑秒级项（语法 + 契约 + 旅程 + 导航）
 *
 * 组成：
 *   ① 语法：node --check（server.js / routes_*.js / scripts 下关键 js）
 *   ② 页面内联脚本语法：check_inline_js.js
 *   ③ 导航 SSOT：verify_nav_ssot.js + verify_dirnav_render.js
 *   ④ 端点覆盖（双向，含孤儿新增检测）：audit_route_coverage.js
 *   ⑤ 契约单点真源：verify_contract_ssot.js
 *   ⑥ 客户上手旅程：verify_customer_journey.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const QUICK = process.argv.includes('--quick');

function runNode(args) {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const out = String(r.stdout || '') + String(r.stderr || '');
  return { code: r.status == null ? 1 : r.status, out };
}
function tail(out, n) {
  const lines = String(out || '').split(/\r?\n/).filter((l) => l.trim());
  return lines.slice(-n).join('\n');
}

const results = [];
function step(name, fn) {
  const t0 = Date.now();
  const { code, out } = fn();
  const ok = code === 0;
  results.push({ name, ok, ms: Date.now() - t0, out });
  console.log('%s %s（%dms）', ok ? '✓' : '✗', name, Date.now() - t0);
  if (!ok) console.log(tail(out, 20).split('\n').map((l) => '    ' + l).join('\n'));
}

console.log('═'.repeat(66));
console.log('一键回归' + (QUICK ? '（quick）' : ''));
console.log('═'.repeat(66));

// ① 语法
step('语法检查 node --check', () => {
  const files = ['server.js']
    .concat(fs.readdirSync(ROOT).filter((f) => /^routes_.*\.js$/.test(f)))
    .concat(fs.readdirSync(ROOT).filter((f) => /^(bid_kernel|campaign_store|growth_attrib|event_dict|case_study|delivery_engine|ltv_model|ai_native)\.js$/.test(f)));
  for (const f of files) {
    const r = runNode(['--check', f]);
    if (r.code !== 0) { console.log('    语法错误：' + f); return { code: 1, out: r.out }; }
  }
  return { code: 0, out: files.length + ' 个文件' };
});

// ② 内联脚本
step('页面内联 JS 语法 check_inline_js', () => runNode([path.join('scripts', 'check_inline_js.js')]));

// ③ 导航
step('导航 SSOT verify_nav_ssot', () => runNode([path.join('scripts', 'verify_nav_ssot.js')]));
step('三级目录渲染 verify_dirnav_render', () => runNode([path.join('scripts', 'verify_dirnav_render.js')]));

// ④ 端点覆盖
step('端点覆盖（孤儿新增检测）audit_route_coverage', () => runNode([path.join('scripts', 'audit_route_coverage.js')]));

// ⑤ 契约
step('契约单点真源 verify_contract_ssot', () => runNode([path.join('scripts', 'verify_contract_ssot.js')]));

// ⑥ 客户旅程
step('客户上手旅程 verify_customer_journey', () => runNode([path.join('scripts', 'verify_customer_journey.js')]));

if (!QUICK) {
  // 只读回归（不写库）逐个跑；任一项 FAIL 只报告，由人判断是否需要修
  const extra = ['verify_campaign_list.js', 'verify_media_lib.js'];
  for (const f of extra) {
    if (!fs.existsSync(path.join(ROOT, 'scripts', f))) continue;
    step('只读回归 ' + f, () => runNode([path.join('scripts', f)]));
  }
}

const bad = results.filter((r) => !r.ok);
console.log('\n' + '═'.repeat(66));
console.log('结果: %d 项通过 / %d 项失败（共 %d 项）', results.length - bad.length, bad.length, results.length);
bad.forEach((r) => console.log('  ✗ ' + r.name));
console.log('═'.repeat(66));
process.exit(bad.length ? 1 : 0);
