// 线上页面自检：确认某个 URL 的 HTML 里导航/会话四件套齐全且顺序正确
// 用法：node scripts/check_live_page.js [base] [path...]
//   例：node scripts/check_live_page.js https://dellai.xyz /waterfall.html /campaigns.html
// 检查项：
//   ① <head> 里 <meta charset> 之后紧跟 /admin.js（编码声明必须最前，否则中文乱码）
//   ② <body> 后有 #ctop（console_top 挂载点）
//   ③ </body> 前按 sitemap → console_top → domainnav 顺序引入
//   ④ 不重复引入 admin.js / console_top.js
const base = process.argv[2] || 'http://127.0.0.1:8080';
const paths = process.argv.slice(3).length ? process.argv.slice(3)
  : ['/waterfall.html', '/campaigns.html', '/analytics.html', '/adv-report.html', '/login.html'];

(async () => {
  let bad = 0;
  for (const p of paths) {
    const r = await fetch(base + p, { redirect: 'manual' });
    const t = await r.text();
    const head = t.slice(0, t.indexOf('</head>') >= 0 ? t.indexOf('</head>') : 1200);
    const charsetAt = head.search(/<meta\s+charset/i);
    const adminAt = head.indexOf('/admin.js');
    const bodyAt = t.search(/<body[^>]*>/);
    const ctopAt = t.indexOf('id="ctop"');
    const sm = t.indexOf('/sitemap.js');
    const ct = t.indexOf('/console_top.js');
    const dn = t.indexOf('/domainnav.js');
    const isLogin = p.indexOf('login.html') >= 0;
    const probs = [];
    if (r.status !== 200) probs.push('HTTP ' + r.status);
    if (p !== '/login.html' && !isLogin) {
      if (charsetAt >= 0 && !(adminAt > charsetAt)) probs.push('admin.js 未排在 meta charset 之后');
      if (ctopAt < 0 || ctopAt < bodyAt) probs.push('缺 #ctop 或位置不在 body 之后');
      if (!(sm < ct && ct < dn)) probs.push('脚本顺序不是 sitemap→console_top→domainnav');
    }
    if ((t.match(/\/admin\.js/g) || []).length > 1) probs.push('admin.js 重复引入');
    if ((t.match(/\/console_top\.js/g) || []).length > 1) probs.push('console_top.js 重复引入');
    if (probs.length) bad++;
    console.log((probs.length ? '✗ ' : '√ ') + p + (probs.length ? '  ' + probs.join('；') : ''));
  }
  console.log(bad ? ('\n' + bad + ' 个页面有问题') : '\n全部通过');
})();
