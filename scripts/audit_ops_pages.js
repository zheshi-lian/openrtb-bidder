/* audit_ops_pages.js —— 控制台页面【体检查】脚本（只报告，不改文件）
 *
 * 为什么需要它：
 *   导航的"条目对不对"已有 verify_nav_ssot / verify_dirnav_render 守住，
 *   但"页面长得一不一样、点进去卡不卡"它们管不到 ——
 *   而用户实际感受到的"没统一"恰恰来自这里：
 *     ① 全站页头（design.css 的 header）与页面自带 <style> 打架；
 *     ② 顶栏二级 tab、三级 pill、页面页头三处都在说"我在哪"（三条导航条）；
 *     ③ 同一个取数函数首屏被打两遍。
 *   这些都能静态查出来，不必靠人一页页点。
 *
 * 检查项：
 *   A. 引了 design.css（页头/表格/按钮的视觉基线）
 *   B. 页头格式：<header> 里只有 <b> 主标题 + <span class="hint"> 说明，
 *      混进 <a>/<button>/<h1>/<h2> 都会让它看起来像第三条导航条
 *   C. 残留返回链接（← 返回首页 / 返回上级）—— 回父页点三级目录第一颗 pill 即可
 *   D. 内联 <style> 里【与 design.css 完全重复】的规则数
 *      （页面 <style> 在 design.css 之前 → 那些规则从来没生效过，纯冗余）
 *   E. 标题一致性：父页对域 label，子页对 pill 名（点进来不该换个名字）
 *   F. 脚本顺序：sitemap → console_top → domainnav
 *   G. 首屏取数是否被打了两遍（Auth.ready() 分支 与 Auth.onAuth 各调一次，
 *      注意 if/else 写法是正常的）
 *   H. #ctop / #dirnav 容器存在与顺序
 *   I. 页头说明里是否还在写"归属 xx 模块/位于 xx 域"——位置由导航表达，页头只说能干什么
 *
 * 用法： node scripts/audit_ops_pages.js [文件名片段...]   不传 = 全部控制台页
 */
'use strict';
const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');

const DUP_LIMIT = 5;   // 内联样式里与 design.css 重复的规则数超过这个量，就是在另画一套

const SITE = (function () {
  const w = {};
  new Function('window', 'console', fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8'))(w, console);
  return w.AppLinkSite;
})();

// ── design.css 的选择器集合（与 scripts/prune_dup_css.py 同一口径）──────
function scanDesign() {
  const raw = fs.readFileSync(path.join(PUB, 'design.css'), 'utf8');
  const nc = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const sels = new Set();
  const props = new Map();     // 选择器 -> 它改了哪些属性（判断"真冲突"要用）
  const walk = (txt) => {
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(txt)) !== null) {
      const ps = new Set((m[2].match(/[a-z-]+\s*:/g) || []).map(x => x.replace(/\s*:$/, '')));
      m[1].split(',').forEach(s => {
        s = s.replace(/\s+/g, ' ').trim().replace(/}$/, '').trim();
        if (!s || s.startsWith('@')) return;
        sels.add(s);
        if (!props.has(s)) props.set(s, new Set());
        ps.forEach(p => props.get(s).add(p));
      });
    }
  };
  walk(nc);
  return { sels, props };
}
const DESIGN = scanDesign();
const DSELS = DESIGN.sels;
const DPROPS = DESIGN.props;

function splitRules(css) {
  const out = [];
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/') { const j = css.indexOf('*/', i); if (j < 0) break; i = j + 2; continue; }
    if (css[i] === '@') {
      const j = css.indexOf('{', i);
      if (j < 0) break;
      let d = 1, k = j + 1;
      while (k < css.length && d) { if (css[k] === '{') d++; else if (css[k] === '}') d--; k++; }
      out.push({ sel: '@', body: css.slice(i, k) }); i = k; continue;
    }
    const j = css.indexOf('{', i);
    if (j < 0) { out.push({ sel: null, body: css.slice(i) }); break; }
    const sel = css.slice(i, j);
    let d = 1, k = j + 1;
    while (k < css.length && d) { if (css[k] === '{') d++; else if (css[k] === '}') d--; k++; }
    out.push({ sel, body: css.slice(j, k) });
    i = k;
  }
  return out;
}

function dupRuleCount(css) {
  let n = 0;
  splitRules(css).forEach(r => {
    if (!r.sel || r.sel === '@') return;
    const parts = r.sel.split(',').map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (parts.length && parts.every(p => DSELS.has(p))) n++;
  });
  return n;
}

// 页面在目录里的名字：子页取 link label；父页取域 label（父页代表整个域）
function navNameOf(file) {
  const p = '/' + file;
  for (const d of SITE.DOMAINS) {
    for (const l of d.links) if (SITE.pathOf(l.href) === p) return l.label;
  }
  for (const d of SITE.DOMAINS) {
    if (SITE.pathOf(d.parent) === p) return d.label;
  }
  return null;
}

// 豁免：登录/注册页刻意不参与控制台页头与三件套 —— 它们自带会话逻辑，
// 也不属于任何角色链路（与 check_live_page.js / ensure_console_nav.py 同一口径）。
const EXEMPT = new Set(['login.html', 'register.html']);

// 主标题里的 badge / tag 是状态标记，不是标题的一部分，比较时要先摘掉
const MARK_RE = /\s*<span class="(?:badge|tag)"[^>]*>[\s\S]*?<\/span>/g;

// HTML 注释里的文字不算"内容"（注释里描述历史改动会误报）
const stripComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '');

const all = fs.readdirSync(PUB).filter(f => f.endsWith('.html') && !f.includes('备份'));
const target = all.filter(f => /console_top\.js/.test(fs.readFileSync(path.join(PUB, f), 'utf8')));
const kws = process.argv.slice(2);
const list = kws.length ? target.filter(f => kws.some(k => f.includes(k))) : target;

console.log('控制台页面体检  共 %d 页（design.css 选择器 %d 个；内联重复规则 > %d 条视为自画一套）',
  list.length, DSELS.size, DUP_LIMIT);
console.log('='.repeat(78));

let total = 0;
const findings = [];

for (const f of list.sort()) {
  const src = fs.readFileSync(path.join(PUB, f), 'utf8');
  const bare = stripComments(src);
  const issues = [];
  const exempt = EXEMPT.has(f);

  // A
  if (!exempt && !/href="(?:[^"]*\/)?design\.css"/.test(bare)) issues.push('未引 design.css');

  // B 页头
  const hm = bare.match(/<header[^>]*>([\s\S]*?)<\/header>/);
  if (!hm) {
    if (!exempt) issues.push('缺 <header>（全站页头唯一实现）');
  } else {
    const inner = hm[1];
    if (!/<b>/.test(inner)) issues.push('页头缺 <b> 主标题');
    if (!/class="hint"/.test(inner)) issues.push('页头缺 span.hint 说明');
    if (/<a\s/.test(inner)) issues.push('页头里混了 <a>（应下沉到内容区）');
    if (/<button/.test(inner)) issues.push('页头里混了 <button>（应下沉到内容区）');
    if (/<h1|<h2/.test(inner)) issues.push('页头用 <h1>/<h2> 而非 <b>');
  }

  // C 返回链接（在剥掉注释后的正文里找）
  const back = (bare.match(/←\s*返回|返回首页|返回上级|返回上一级/g) || []).length;
  if (back) issues.push('残留返回链接 x' + back);

  // D 与 design.css 重复的内联规则
  let dup = 0, inlineBytes = 0;
  const re = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let m;
  while ((m = re.exec(src)) !== null) { inlineBytes += m[1].length; dup += dupRuleCount(m[1]); }
  if (dup > DUP_LIMIT) issues.push('内联样式与 design.css 重复 ' + dup + ' 条（可用 scripts/prune_dup_css.py 清理）');

  // E 标题一致（主标题只比【正文】：badge/tag 与括号补充说明不算标题）
  const nav = navNameOf(f);
  const bRaw = hm ? (hm[1].match(/<b>([\s\S]*?)<\/b>/) || [])[1] || '' : '';
  const bTitle = bRaw.replace(MARK_RE, '').replace(/（[^）]*）/g, '').trim();
  if (nav && bTitle && bTitle !== nav) issues.push('主标题「' + bTitle + '」≠ 导航名「' + nav + '」');

  // F 脚本顺序（导航三件套可合并为 nav-bundle.js 一个请求，内部顺序由构建脚本保证）
  const iBundle = src.search(/src="(?:[^"]*\/)?nav-bundle\.js"/);
  const iSm = src.search(/src="(?:[^"]*\/)?sitemap\.js"/);
  const iCt = src.search(/src="(?:[^"]*\/)?console_top\.js"/);
  const iDn = src.search(/src="(?:[^"]*\/)?domainnav\.js"/);
  if (iBundle >= 0) {
    if (iSm >= 0) issues.push('已引 nav-bundle.js 又单独引 sitemap.js');
    if (iDn >= 0) issues.push('已引 nav-bundle.js 又单独引 domainnav.js');
  } else if (!exempt) {
    if (iSm < 0) issues.push('缺 sitemap.js（或改用 nav-bundle.js）');
    if (iDn < 0) issues.push('缺 domainnav.js（三级目录不会渲染；或改用 nav-bundle.js）');
    if (iSm >= 0 && iCt >= 0 && iSm > iCt) issues.push('sitemap.js 排在 console_top.js 之后');
    if (iCt >= 0 && iDn >= 0 && iCt > iDn) issues.push('console_top.js 排在 domainnav.js 之后');
  }

  // G 首屏取数双调用：if(...Auth.ready...) 分支之后【另起一句】Auth.onAuth(...)
  //   ⚠ if / else if 的写法只走一条分支，是正常的，不能报。
  const lines = bare.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/Auth\.ready\s*\(/.test(lines[i])) continue;
    if (!/^\s*if\s*\(/.test(lines[i])) continue;
    const next = (lines[i + 1] || '').trim();
    if (/Auth\.onAuth/.test(next) && !/^\s*else\b/.test(next)) {
      issues.push('第 ' + (i + 1) + ' 行起：取数被打两遍（Auth.ready 分支 + 独立的 Auth.onAuth）');
      break;
    }
  }

  // H 容器
  const iCtop = bare.search(/id="ctop"/);
  const iDirnav = bare.search(/id="dirnav"/);
  if (iCtop < 0 && !exempt) issues.push('缺 #ctop 容器');
  if (iDirnav >= 0 && iCtop >= 0 && iDirnav < iCtop) issues.push('#dirnav 排在 #ctop 之前');

  // I 页头说明里还在讲位置
  if (hm) {
    const hint = (hm[1].match(/class="hint"[^>]*>([\s\S]*?)<\/span>/) || [])[1] || '';
    if (/归属|隶属于|本页位[于于]|属于.*模块|业务层模块/.test(hint)) {
      issues.push('页头说明还在写"归属 xx 模块"——位置应由导航表达，页头只说能干什么');
    }
  }

  // J 页面自定义类被 design.css 覆盖 => "我写了样式但没生效"
  //   页面 <style> 在 design.css 之前，两者都是单类选择器时，后加载的 design.css 赢。
  //   典型：`<span class="pill p0">` 里 .p0{background:…} 永远输给 .pill{background:…}，
  //   于是"活动状态标签"四种状态看起来全是同一个灰 —— 代码里写了颜色，屏幕上没有。
  //   ⚠ 只有【两者改的属性有交集】才算真冲突：class="card hide" 里 .hide{display:none}
  //     与 .card{} 各管各的，不会互相盖掉 —— 不加这一层判断会满屏假警报。
  const mySingle = new Map();     // 类名 -> 该规则改的属性集合
  const sre = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let sm;
  while ((sm = sre.exec(src)) !== null) {
    splitRules(sm[1]).forEach(r => {
      if (!r.sel) return;
      const s = r.sel.replace(/\s+/g, ' ').trim();
      if (!/^\.[A-Za-z][\w-]*$/.test(s)) return;
      const props = new Set((r.body.match(/[a-z-]+\s*:/g) || []).map(x => x.replace(/\s*:$/, '')));
      mySingle.set(s.slice(1), props);
    });
  }
  if (mySingle.size) {
    const cre = /\sclass="([^"]+)"/g;
    let cm;
    const seen = new Set();
    while ((cm = cre.exec(bare)) !== null) {
      const cls = cm[1].split(/\s+/).filter(Boolean);
      const mine = cls.filter(c => mySingle.has(c) && !DSELS.has('.' + c));
      const theirs = cls.filter(c => DSELS.has('.' + c));
      mine.forEach(c => {
        const mp = mySingle.get(c);
        theirs.forEach(t => {
          const dp = DPROPS.get('.' + t) || new Set();
          const inter = Array.from(mp).filter(p => dp.has(p));
          if (!inter.length) return;
          const key = '.' + c + ' 与 .' + t + '（冲突属性: ' + inter.join(',') + '）';
          if (seen.has(key)) return;
          seen.add(key);
          issues.push('样式失效：' + key + ' → 页面定义的 .' + c + ' 被 design.css 覆盖，改用 design.css 的语义类（如 .tag.ok / .btn.ghost）');
        });
      });
    }
  }

  if (issues.length) {
    total += issues.length;
    findings.push([f, issues, inlineBytes, dup]);
  }
}

findings.forEach(([f, issues, ib, dup]) => {
  console.log('\n' + f + (ib ? '  (内联样式 ' + ib + 'B / 重复 ' + dup + ' 条)' : ''));
  issues.forEach(x => console.log('   ! ' + x));
});

console.log('\n' + '='.repeat(78));
console.log('共 %d 页，%d 页有问题，%d 项；%d 页通过全部检查',
  list.length, findings.length, total, list.length - findings.length);
process.exit(0);
