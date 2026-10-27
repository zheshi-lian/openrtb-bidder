/* audit_route_coverage.js —— 端点覆盖审计（双向）
 *
 * 方向 A：回归脚本在调、但服务端没注册 → 实际会 404（假绿）。
 * 方向 B：服务端注册了、但全仓没有任何地方引用 → 孤儿端点（能力写了没人用得上）。
 *
 * 为什么要有方向 B（2026-10-26 走查结论，最贵的那类缺陷长这样）：
 *   /api/account/forgot + /reset + 真 SMTP 全实现了，public 下 0 个页面调用 →
 *   客户忘密码只能永久失去账户；/api/creatives/:id/diagnosis 实现了、0 调用；
 *   adv_campaign.target_units 连竞价热路径过滤都写了、前端没有选择器。
 *   三件事的共同点是：后端记为 done，验收停在"接口返回 200"，没人确认"用户能不能走到它"。
 *
 * 怎么用：
 *   node scripts/audit_route_coverage.js           审计（新增孤儿会让退出码 = 1）
 *   node scripts/audit_route_coverage.js --init     重建基线（接受当前全部孤儿为存量）
 *
 * 基线：scripts/orphan_routes_baseline.json。存量孤儿不阻断（历史债），
 * 但**新增**孤儿必须接线或显式写进 allow 并注明原因 —— 只防增量，不要求一次还清。
 *
 * ⚠ 匹配必须精确到路径：/api/osint/fetch-log 与 /api/osint/status 前缀相同，
 *    前缀匹配会把缺失的具体路径误判为已覆盖（假阴性）。:param 规范化成 [^/]+。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'orphan_routes_baseline.json');
const INIT = process.argv.includes('--init');

// '/api/x/:id' → /^\/api\/x\/[^/]+$/
function pathToRe(p) {
  const esc = p
    .replace(/:[A-Za-z0-9_]+/g, '\u0001')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\u0001/g, '[^/]+');
  return new RegExp('^' + esc + '$');
}

function collectRoutes(file, out, retired) {
  let src;
  try { src = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  // all/patch 也算注册：/api/track/mmp-postback 就是用 app.all 挂的（此前只认 get/post/put/delete，
  // 会把它误报成"未注册"）。
  const re = /app\.(get|post|put|delete|patch|all)\(\s*['"`](\/api\/[^'"`]*)['"`]/g;
  let m;
  while ((m = re.exec(src))) {
    out.add(m[2]);
    // 410 桩 = 已下线端点的退役位（带迁移指引，先例 routes_ops.js）：不算孤儿、不算退役回归。
    // 内联写法看注册点后 320 字符；共享 handler 常量（const xxxGone = ... 在注册行之前）回搜定义处。
    let is410 = /status\(410\)/.test(src.slice(m.index, m.index + 320));
    if (!is410) {
      const hm = /^\s*,\s*([A-Za-z_$][\w$]*)\s*[,)]/.exec(src.slice(m.index + m[0].length));
      if (hm) {
        const def = src.lastIndexOf(hm[1] + ' =', m.index);
        if (def >= 0 && /status\(410\)/.test(src.slice(def, def + 400))) is410 = true;
      }
    }
    if (is410) retired.add(m[2]);
  }
}

const routeSet = new Set();
const retiredSet = new Set();
collectRoutes(path.join(ROOT, 'server.js'), routeSet, retiredSet);
collectRoutes(path.join(ROOT, 'billing_chain.js'), routeSet, retiredSet); // 计费链路模块（2026-10-27 拆出，注册 /notify 等 9 条）
const routeFiles = fs.readdirSync(ROOT).filter((f) => /^routes_.*\.js$/.test(f));
routeFiles.forEach((f) => collectRoutes(path.join(ROOT, f), routeSet, retiredSet));
const routeRes = Array.from(routeSet).map((p) => [p, pathToRe(p)]);

// ── 方向 A：回归脚本调用但未注册 ──────────────────────────────
const called = new Map();
for (const fn of fs.readdirSync(ROOT)) {
  if (!/^verify_.*\.js$/.test(fn)) continue;
  const src = fs.readFileSync(path.join(ROOT, fn), 'utf8');
  const re = /['"`](\/api\/[A-Za-z0-9\-_/]*)['"`]/g;
  let m;
  while ((m = re.exec(src))) {
    if (!called.has(m[1])) called.set(m[1], fn);
  }
}
const missing = [];
const loose = [];   // 拼接写法：调用的是集合路径（/x/），服务端只注册了 /x/:id —— 能调通，只是写法糙
called.forEach((fn, p) => {
  const clean = p.split('?')[0].replace(/\/$/, '');
  if (routeRes.some(([, re]) => re.test(clean))) return;
  // 拼接/前缀写法：脚本里写 '/api/x/loop/'（断言页面是否含该串）或 '/api/x/'+id，
  // 服务端注册的是 /api/x/loop/:id 或 /api/x/loop/status —— 能调通，不算缺失。
  if (routeRes.some(([rp]) => rp.startsWith(clean + '/'))) { loose.push({ path: p, from: fn }); return; }
  missing.push({ path: p, from: fn });
});

// ── 方向 B：注册了但没人引用（孤儿）────────────────────────────
// 收集 public/ docs/ scripts/ 下所有 html|js|md 里出现的 '/api/...' 字符串。
// 先抹掉路由定义语句本身（否则 app.get('/api/x') 里的字符串会被当成"引用"，永远查不出孤儿）。
function collectRefs() {
  const refs = new Set();
  const refsSlash = new Set();   // 保留尾斜杠原始引用（宽松档要用；见下方 refsSlash 合并）
  const fromFile = (p) => {
    if (/改前备份|_backup|\.min\./.test(path.basename(p))) return;   // 备份不算引用
    let src;
    try { src = fs.readFileSync(p, 'utf8'); } catch (err) { return; }
    src = src.replace(/app\.(get|post|put|delete|patch|all)\(\s*['"`][^'"`]*['"`]/g, '');
    // 2026-10-27 盲区修复①：不再要求闭合引号紧跟路径——fetch('/api/x?days='+n) 这类
    // 「查询串写在同一字面量里」的引用此前整条丢失（捕获在 '?' 断掉后又要求引号 → 不匹配）。
    // 仍要求有起始引号：裸散文（"调 POST /api/x 现场校验"这类文档行）不算引用。
    const re = /['"`](\/api\/[A-Za-z0-9\-_/]*)/g;
    let m;
    while ((m = re.exec(src))) { const raw = m[1].split('?')[0]; if (raw.endsWith('/')) refsSlash.add(raw); refs.add(raw.replace(/\/$/, '')); }
  };
  const walk = (dir) => {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === 'uploads' || e.name === 'data') continue;
        walk(p);
      } else if (/\.(html|js|md)$/.test(e.name)) fromFile(p);
    }
  };
  ['public', 'docs', 'scripts'].forEach((d) => walk(path.join(ROOT, d)));
  // 根目录的 verify_*.js（历史原因没进 scripts/，如 verify_modules_abcd.js）也是真实调用方
  fs.readdirSync(ROOT).filter((f) => /^verify_.*\.js$/.test(f)).forEach((f) => fromFile(path.join(ROOT, f)));
  return { refs, refsSlash };
}
const { refs, refsSlash } = collectRefs();
// 2026-10-27 盲区修复②：前缀引用算「宽松已接线」。页面大量使用 fetch('/api/x/'+id) 拼接，
// 字面量只有前缀 '/api/x/'，精确匹配把已接线的端点误报成孤儿（10-26 分诊实测 219 条里 104 条属此类）。
// 宽松档规则（防止超宽前缀把真孤儿也"覆盖"掉）：
//   · 引用至少 2 段（如 /api/admin/review 可覆盖 /api/admin/review/batch）；
//   · 只有 1 段且带尾斜杠（如 /api/tickets/，来自 '/api/tickets/'+id 拼接）时，
//     仅当路由剩余首段是 :param 才覆盖（/api/tickets/:id ✓，/api/admin/bid-snapshot ✗）；
//   · /api、/api/ 永不作为宽松前缀。
function _segs(p) { return p.replace(/^\/api\/?/, '').split('/').filter(Boolean); }
const looseWired = routeRes
  .filter(([p]) => Array.from(refs).some((r) => {
    if (r === '/api' || r === '/api/' || r.length < 6 || p === r || !p.startsWith(r)) return false;
    if (!(r.endsWith('/') || p.charAt(r.length) === '/')) return false;
    const n = _segs(r).length;
    if (n >= 2) return true;
    // 1 段前缀：refs 已去尾斜杠，所以这里的 r 必然不带斜杠 —— 用 refsSlash 里带斜杠的
    // 原始引用补判（'/api/identity/' + id + '/apps' 这类拼接，宽松档注释原本就要求覆盖）。
    return Array.from(refsSlash || []).some((rs) => rs === r + '/' && p.slice((r + '/').length).split('/')[0].startsWith(':'));
  }))
  .map(([p]) => p);
const orphans = routeRes
  .filter(([p, re]) => !Array.from(refs).some((r) => re.test(r)) && !looseWired.includes(p) && !retiredSet.has(p))
  .map(([p]) => p)
  .sort();

let baseline = { allow: [] };
try { baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch (e) {}
const allow = new Set(baseline.allow || []);

const fresh = orphans.filter((p) => !allow.has(p));   // 新增孤儿：必须处理
const fixed = Array.from(allow).filter((p) => !orphans.includes(p)); // 存量已接线

// ── 分诊结论可执行化（2026-10-27）──────────────────────────────────
// 背景：分诊文档 docs/orphan_triage_2026-10-26.md 给 219 条孤儿逐条定了 action，
// 但那份结论是"文档"，不与代码联动 —— 宽松档上线后，被判 WIRE（待接线）的端点
// 反而因为前缀匹配被算成"已接线"，从报警里消失，分诊白做了。
// 现在：审计读 orphan_routes_triage.json，把 WIRE/FIX/PLAN 当作可跟踪 backlog，
// 每次报告进度；新增端点必须接线**或**在 triage 里登记 action，否则 FAIL。
let triage = { items: [] };
try { triage = JSON.parse(fs.readFileSync(path.join(__dirname, 'orphan_routes_triage.json'), 'utf8')); } catch (e) {}
const tri = new Map();
(triage.items || []).forEach((i) => { if (i && i.path) tri.set(i.path, i); });
const ACTION_BACKLOG = ['WIRE', 'FIX', 'PLAN'];
const backlog = (triage.items || []).filter((i) => ACTION_BACKLOG.indexOf(i.action) >= 0);
const backlogLoose = backlog.filter((i) => looseWired.indexOf(i.path) >= 0);
const backlogOrphan = backlog.filter((i) => orphans.indexOf(i.path) >= 0);
const backlogDone = backlog.filter((i) => orphans.indexOf(i.path) < 0 && looseWired.indexOf(i.path) < 0);
const freshUntriaged = fresh.filter((p) => !tri.has(p));   // 新增且没登记 → FAIL
const freshTriaged = fresh.filter((p) => tri.has(p));      // 新增但已登记 → 转跟踪

console.log('═'.repeat(66));
console.log('路由覆盖审计（双向 · 精确匹配）');
console.log('═'.repeat(66));
console.log('服务端已注册 /api 路由: %d 条（server.js + %d 个 routes_*）', routeSet.size, routeFiles.length);
console.log('全仓引用到的 /api 路径: %d 个', refs.size);
console.log('');

console.log('[A] 回归脚本调用但服务端未注册（会 404）');
if (!missing.length) console.log('  ✓ 无');
else missing.forEach((x) => console.log('  ✗ %s  ← %s', x.path, x.from));
if (loose.length) {
  console.log('  · 以下为拼接写法（调用集合路径、服务端注册的是 :id 子路径），能调通，不算缺失：');
  loose.forEach((x) => console.log('      %s  ← %s', x.path, x.from));
}
console.log('');

console.log('[B] 孤儿端点（已注册、全仓无引用）：%d 条', orphans.length);
console.log('    基线存量: %d 条 · 本次新增: %d 条 · 基线中已接线: %d 条 · 410 退役桩: %d 条',
  allow.size, fresh.length, fixed.length, retiredSet.size);
if (looseWired.length) {
  console.log('  · 以下 %d 条为拼接/前缀引用（宽松已接线，不算孤儿；若属于误判请改成完整路径引用）：', looseWired.length);
  looseWired.forEach((p) => console.log('      %s', p));
}
if (INIT) {
  fs.writeFileSync(BASELINE, JSON.stringify({
    generated_at: new Date().toISOString(),
    note: '存量孤儿白名单：历史债，不阻断；新增孤儿必须接线或在此注明原因。',
    allow: orphans,
  }, null, 2), 'utf8');
  console.log('    → 已重建基线（%d 条写入 orphan_routes_baseline.json）', orphans.length);
} else {
  if (freshUntriaged.length) {
    console.log('    ✗ 新增孤儿且未登记分诊（必须接线，或在 orphan_routes_triage.json 登记 action）：');
    freshUntriaged.forEach((p) => console.log('       %s', p));
  }
  if (freshTriaged.length) {
    console.log('    · 新增但已登记分诊（转为跟踪项，不阻断）：');
    freshTriaged.forEach((p) => console.log('       %s  [%s] %s', p, tri.get(p).action, tri.get(p).target || ''));
  }
  if (fixed.length) {
    console.log('    ✓ 已接线（可从基线移除）：');
    fixed.forEach((p) => console.log('       %s', p));
  }
}

// [C] 分诊 backlog 进度：把"文档里的结论"变成每次都能看到进度条
console.log('');
console.log('[C] 分诊 backlog（orphan_routes_triage.json：WIRE/FIX/PLAN）');
console.log('    待办 %d 条：仍为孤儿 %d · 被宽松档覆盖（需人工确认）%d · 已接线 %d',
  backlog.length, backlogOrphan.length, backlogLoose.length, backlogDone.length);
if (backlogLoose.length) {
  console.log('    ⚠ 以下被宽松档当作已接线，但分诊判定仍待接线 —— 请人工确认是真接线还是误判：');
  backlogLoose.forEach((i) => console.log('       %s  → %s', i.path, i.target || ''));
}
if (backlogOrphan.length) {
  const show = backlogOrphan.slice(0, 30);
  console.log('    待接线清单（前 %d 条）：', show.length);
  show.forEach((i) => console.log('       [%s] %s  → %s', i.priority || '-', i.path, i.target || ''));
  if (backlogOrphan.length > show.length) console.log('       …另有 %d 条', backlogOrphan.length - show.length);
}
console.log('═'.repeat(66));

const fail = missing.length > 0 || (!INIT && freshUntriaged.length > 0);
if (fail) {
  console.log('结果: FAIL（方向 A 缺失 %d / 新增未登记孤儿 %d）', missing.length, freshUntriaged.length);
  process.exit(1);
}
console.log('结果: PASS（分诊 backlog %d 条，其中已接线 %d）', backlog.length, backlogDone.length);
