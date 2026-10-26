/* verify_nav_ssot.js —— 全站导航目录（一二三级）一致性回归
 *
 * 校验内容：
 *   A. sitemap.js 数据自洽：
 *      · 域 key 唯一
 *      · 同一页面不跨域重复归属（页面只能属于一个域，否则三级目录会渲染两套）
 *      · role 合法（admin / advertiser / publisher）
 *      · links 的 href 不重复
 *   B. 每个三级页（有 links 的域的 parent + 其 links）：
 *      · HTTP 200
 *      · 引入了 sitemap.js，且排在 nav.js / console_top.js / domainnav.js 之前
 *        （三者执行时要读 window.AppLinkSite，顺序错了目录就整条消失）
 *      · 引入了 domainnav.js（否则进入该页看不到三级目录 —— 此前 waterfall/adv-media 的事故）
 *   C. 无双顶栏：同一页面不同时引入 nav.js 与 console_top.js
 *
 * 用法：node scripts/verify_nav_ssot.js [baseUrl]  默认 http://127.0.0.1:8080
 *
 * 2026-10-27 假红治理：重启后 server.js 的 init()（建表 DDL + 60 个路由模块）要跑几十秒才 listen，
 * 在这个窗口跑本脚本，所有三级页 GET 都是 ECONNREFUSED → 50 页集体假红（"依赖服务热身"）。
 * 对策：开跑前先等 BASE 就绪（默认最多 90s）；页检查中 status=0（拒连/超时）自动重试两次。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const BASE = process.argv.filter((a) => !a.startsWith('--'))[2] || 'http://127.0.0.1:8080';
const WAIT_MS = Number((process.argv.find((a) => a.startsWith('--wait=')) || '').split('=')[1]) || 90000;
const PUB = path.join(__dirname, '..', 'public');
const VALID_ROLES = ['admin', 'advertiser', 'publisher'];

let pass = 0, fail = 0;
const ok = (m) => { pass++; console.log('  PASS ' + m); };
const bad = (m) => { fail++; console.log('  FAIL ' + m); };
const assert = (c, m) => (c ? ok(m) : bad(m));

function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    req.on('error', (e) => resolve({ status: 0, body: '', err: e.message }));
    req.setTimeout(15000, () => { req.destroy(); resolve({ status: 0, body: '', err: 'timeout' }); });
  });
}

// status=0 = 连接层失败（拒连/超时），不是页面问题：短暂退避后重试，仍失败才如实计红。
async function getStable(url, tries) {
  let r = await get(url);
  for (let i = 1; r.status === 0 && i < (tries || 3); i++) {
    await new Promise((res) => setTimeout(res, 2000));
    r = await get(url);
  }
  return r;
}

// 服务就绪门：重启后 init() 未完成时端口还没 listen，此时跑回归只会得到一屏连接拒绝假红。
async function waitReady() {
  const t0 = Date.now();
  for (;;) {
    const r = await get(BASE + '/');
    if (r.status === 200) return true;
    if (Date.now() - t0 > WAIT_MS) return false;
    await new Promise((res) => setTimeout(res, 1500));
  }
}

// 在 Node 里跑一遍 sitemap.js（它只挂 window），拿到 DOMAINS
function loadSitemap() {
  const src = fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8');
  const sandbox = { window: {}, console };
  const fn = new Function('window', 'console', src);
  fn(sandbox.window, sandbox.console);
  return sandbox.window.AppLinkSite;
}

(async function main() {
  console.log('═'.repeat(64));
  console.log('全站导航目录一致性回归  base=' + BASE);
  console.log('═'.repeat(64));

  console.log('\n[0] 服务就绪检查（最多等 ' + Math.round(WAIT_MS / 1000) + 's，覆盖重启 init() 窗口）');
  if (!(await waitReady())) {
    bad('BASE ' + BASE + ' 在 ' + Math.round(WAIT_MS / 1000) + 's 内未就绪 —— 服务没起来或地址不对，本次结果无效');
    console.log('\n结果: %d PASS / %d FAIL', pass, fail);
    process.exit(1);
  }
  ok('服务已就绪（HTTP 200）');

  // ── A. 数据自洽 ────────────────────────────────────────────
  console.log('\n[A] sitemap.js 数据自洽');
  const SITE = loadSitemap();
  assert(!!SITE && Array.isArray(SITE.DOMAINS), 'sitemap.js 可加载且导出 DOMAINS');
  if (!SITE) { console.log('\n结果: FAIL (无法继续)'); process.exit(1); }

  const keys = new Set(), owner = new Map();
  let dupKey = null, dupPage = null, badRole = null, dupLink = null;

  SITE.DOMAINS.forEach((d) => {
    if (keys.has(d.key)) dupKey = d.key;
    keys.add(d.key);
    if (VALID_ROLES.indexOf(d.role) < 0) badRole = d.key + ':' + d.role;

    // 同域内 parent 与 links 首项通常是同一页（父页本身也是入口之一），不视为冲突；
    // 只有【跨不同域】重复归属才算问题 —— 那会让同一页面渲染出两套三级目录。
    const pages = new Set([SITE.pathOf(d.parent)].concat(d.links.map((l) => SITE.pathOf(l.href))));
    pages.forEach((p) => {
      if (owner.has(p) && owner.get(p) !== d.key) dupPage = p + ' (' + owner.get(p) + ' ↔ ' + d.key + ')';
      else owner.set(p, d.key);
    });
    const seen = new Set();
    d.links.forEach((l) => {
      if (seen.has(l.href)) dupLink = d.key + ':' + l.href;
      seen.add(l.href);
    });
  });

  assert(!dupKey, '域 key 唯一' + (dupKey ? ' —— 重复: ' + dupKey : ''));
  assert(!badRole, 'role 取值合法' + (badRole ? ' —— 非法: ' + badRole : ''));
  assert(!dupPage, '页面不跨域重复归属' + (dupPage ? ' —— 冲突: ' + dupPage : ''));
  assert(!dupLink, '域内 links 无重复 href' + (dupLink ? ' —— 重复: ' + dupLink : ''));

  // ── B. 三级页挂载与顺序 ────────────────────────────────────
  // 2026-10-22：容忍缓存击穿参数（src="/console_top.js?v=xxx"），否则部署一次击穿 → 46 页 order=false 集体误报
  const NAV_RE = /<script(?![^>]*\bdefer\b)[^>]*\bsrc="(?:[^"]*\/)?(nav\.js|console_top\.js|domainnav\.js)(?:\?[^"]*)?"[^>]*>/gi;
  const threeLevel = new Set();
  const publicPages = new Set();
  SITE.DOMAINS.forEach((d) => {
    if (!d.links.length) return;
    threeLevel.add(SITE.pathOf(d.parent).replace(/^\//, ''));
    d.links.forEach((l) => {
      threeLevel.add(SITE.pathOf(l.href).replace(/^\//, ''));
      // public:true = 不需要登录的文档/C 端页（如 SDK 接入、运营活动领奖）。
      // 它们出现在目录里供人跳转，但【本身不是控制台页】，不该挂 console_top/domainnav，
      // 也不该被本项检查要求挂载（与 console_top.js 的 PAGE_ROLE 跳过 public 是同一口径）。
      if (l.public) publicPages.add(SITE.pathOf(l.href).replace(/^\//, ''));
    });
  });

  console.log('\n[B] 三级页挂载与加载顺序（共 %d 页，public 页不要求挂载）', threeLevel.size - publicPages.size);
  for (const page of Array.from(threeLevel).sort()) {
    const file = path.join(PUB, page);
    if (!fs.existsSync(file)) { bad(page + ' 文件不存在'); continue; }
    const html = fs.readFileSync(file, 'utf8');

    // 2026-10-21：导航三件套（sitemap → console_top → domainnav）可合并成 nav-bundle.js
    // 一个请求。合并包内部的顺序由 scripts/build_nav_bundle.js 保证，
    // 所以引了合并包就视为满足"三件套都在 + 顺序正确"，不再逐个检查。
    // 但要禁止"引了合并包又单独引其中一个"——那会让那段脚本执行两遍。
    // 2026-10-22：页面上的 script 标签可能带缓存击穿参数（src="/sitemap.js?v=15ca3f940d"），
    // 正则必须容忍 ?query，否则部署一次缓存击穿就会让 46 页集体误报"没挂导航"。
    const hasBundle = /src="(?:[^"]*\/)?nav-bundle\.js(?:\?[^"]*)?"/.test(html);
    const smSolo = /src="(?:[^"]*\/)?sitemap\.js(?:\?[^"]*)?"/.test(html);
    const dnSolo = /src="(?:[^"]*\/)?domainnav\.js(?:\?[^"]*)?"/.test(html);
    if (hasBundle && (smSolo || dnSolo)) {
      bad(page + ' 已引 nav-bundle.js 又单独引了其中一个（会重复执行）');
      continue;
    }
    const hasSitemap = hasBundle || smSolo;
    const hasDomainNav = hasBundle || dnSolo;

    // 第一个导航脚本标签出现的位置 vs sitemap.js 的位置
    NAV_RE.lastIndex = 0;
    const firstNav = NAV_RE.exec(html);
    const navIdx = firstNav ? firstNav.index : -1;
    const smIdx = smSolo ? html.search(/src="(?:[^"]*\/)?sitemap\.js(?:\?[^"]*)?"/) : -1;
    const orderOk = hasBundle ? true : (hasSitemap && navIdx >= 0 && smIdx >= 0 && smIdx < navIdx);

    const res = await getStable(BASE + '/' + page);
    // public 页只需能打开（200），不要求挂导航三件套
    const allGood = res.status === 200 && hasSitemap && hasDomainNav && orderOk;
    if (allGood) ok(page);
    else if (publicPages.has(page) && res.status === 200) ok(page + '（public：仅验证可打开，不要求挂导航）');
    else bad(page + '  status=' + res.status + ' sitemap=' + hasSitemap + ' domainnav=' + hasDomainNav + ' order=' + orderOk);
  }

  // ── C. 无双顶栏 ───────────────────────────────────────────
  console.log('\n[C] 双顶栏检查');
  let dual = [];
  for (const fn of fs.readdirSync(PUB)) {
    if (!fn.endsWith('.html') || fn.includes('备份')) continue;
    const html = fs.readFileSync(path.join(PUB, fn), 'utf8');
    if (/src="(?:[^"]*\/)?nav\.js"/.test(html) && /console_top\.js/.test(html)) dual.push(fn);
  }
  assert(dual.length === 0, '无页面同时引入 nav.js 与 console_top.js' + (dual.length ? ' —— ' + dual.join(', ') : ''));

  // ── E. 三级目录「一排」格式（2026-10-19 统一口径）────────────
  //   用户报的三类现象，全部在这一段被钉死：
  //     ① analytics.html 与 growth-overview.html 目录形态不一致；
  //     ② adv-report.html 的 5 个三级目录被拆成 2 排（分区一排 / 子页一排）；
  //     ③ adv-account.html 的 10 个三级目录同样被拆成 7 + 3 两排。
  //   口径：分区 + 三级子页 + 父页入口【同一排】；不再单独挂一排「← 返回上级」；
  //         且【二级 tab 的落地页 = 目录第一颗 pill】，进来就是第一个 tab，不需要再切。
  console.log('\n[E] 三级目录一排格式');
  const dnSrc = fs.readFileSync(path.join(PUB, 'domainnav.js'), 'utf8');
  assert(!/\.dir-sub\b/.test(dnSrc), 'domainnav 不再渲染第二排（.dir-sub）');
  assert(!/dir-back/.test(dnSrc), 'domainnav 不再渲染单独一排返回按钮（.dir-back）');
  assert(/host\.appendChild\(list\)/.test(dnSrc) && !/dir-list dir-sub/.test(dnSrc), '分区与子页挂在同一个 .dir-list 里');

  let notFirst = [];
  SITE.DOMAINS.forEach((d) => {
    if (!d.sections.length && !d.links.length) return; // 0 三级域不渲染目录，跳过
    const parentPath = SITE.pathOf(d.parent);
    // 有 sections → 第一颗 pill 就是父页的分区（父页 = 第一个 tab）；
    // 无 sections → 父页必须要么在 links 首项、要么被 domainnav 补到行首。
    if (d.sections.length) return;
    const inLinks = d.links.some((l) => SITE.pathOf(l.href) === parentPath);
    if (inLinks && SITE.pathOf(d.links[0].href) !== parentPath) {
      notFirst.push(d.key + '（父页 ' + parentPath + ' 不是首项）');
    }
  });
  assert(notFirst.length === 0, '二级 tab 落地页 = 三级目录第一颗 pill' + (notFirst.length ? ' —— ' + notFirst.join('; ') : ''));

  // ── F. 控制台页必须归属某个域（否则它没有三级目录）──────────
  //   挂了 console_top.js 却不在 sitemap 任何域里的页面 = 顶栏有、三级目录没有，
  //   进这类页面时目录会整条消失（与"进三级页看不到目录"是同一类事故）。
  //   白名单里的 4 个是刻意不归属任何域的：登录/注册本身无链路；
  //   账号安全（security.html）三角色共用、只进右上账户菜单；ai-native-demo 是演示台。
  //   ⚠ account.html 已于 2026-10-20 从白名单移出：它现在是「客户与服务」二级的父页
  //     （后台运营要在这里开通账号、管角色与作用域），藏在账号菜单里等于没有入口。
  console.log('\n[F] 控制台页归属（不归属任何域 = 没有三级目录）');
  const ALLOW_NO_DOMAIN = ['security.html', 'login.html', 'register.html', 'ai-native-demo.html'];
  const orphans = [];
  for (const fn of fs.readdirSync(PUB)) {
    if (!fn.endsWith('.html') || fn.includes('备份')) continue;
    const html = fs.readFileSync(path.join(PUB, fn), 'utf8');
    if (!/console_top\.js/.test(html)) continue;
    if (!SITE.domainOf('/' + fn) && ALLOW_NO_DOMAIN.indexOf(fn) < 0) orphans.push(fn);
  }
  assert(orphans.length === 0, '无"有顶栏但无域"的孤儿控制台页' + (orphans.length ? ' —— ' + orphans.join(', ') : ''));

  // ── D. 控制台与官网一级对齐 ────────────────────────────────
  console.log('\n[D] 一级目录（角色面）覆盖');
  VALID_ROLES.forEach((r) => {
    const ds = SITE.domainsOfRole(r);
    assert(ds.length > 0, '角色面 ' + r + ' 有二级入口（' + ds.length + ' 个）');
  });

  console.log('\n' + '═'.repeat(64));
  console.log('结果: %d PASS / %d FAIL', pass, fail);
  console.log('═'.repeat(64));
  process.exit(fail ? 1 : 0);
})();
