/* perf_dirnav_pages.js —— 三级目录"点进去慢"定位器
 *
 * 用户反馈「有些 tab 点击响应很慢」。点三级 pill = 整页跳转，慢可能来自三处：
 *   ① 页面本身（HTML + 各自引的 js/css，每次跳转都要重新下载解析）
 *   ② 页面启动后打的接口（有的页面串行打好几个，有的接口本身就慢）
 *   ③ 服务端渲染/静态压缩
 * 本脚本分别测这三段，输出排行，避免凭感觉改。
 *
 * 用法：node scripts/perf_dirnav_pages.js [baseUrl]  默认 http://127.0.0.1:8080
 */
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const PUB = path.join(__dirname, '..', 'public');
const BASE = process.argv[2] || 'http://127.0.0.1:8080';

function timed(url, method, body) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const u = new URL(url);
    const opt = {
      hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search,
      method: method || 'GET', headers: { 'Accept': '*/*' }
    };
    if (body) { opt.headers['Content-Type'] = 'application/json'; }
    const req = http.request(opt, (res) => {
      let n = 0;
      res.on('data', (d) => (n += d.length));
      res.on('end', () => resolve({ ms: Date.now() - t0, status: res.statusCode, bytes: n }));
    });
    req.on('error', (e) => resolve({ ms: Date.now() - t0, status: 0, err: e.message }));
    req.setTimeout(30000, () => { req.destroy(); resolve({ ms: 30000, status: 0, err: 'timeout' }); });
    if (body) req.write(body);
    req.end();
  });
}

// 从页面源码里抽出它启动时会打的接口（fetch('/api/xxx' ...) / $.get 之类）
function apisOf(html) {
  const set = new Set();
  const re = /fetch\(\s*['"`](\/api\/[^'"`?)]+)/g;
  let m;
  while ((m = re.exec(html))) set.add(m[1]);
  const re2 = /['"`](\/api\/[a-z0-9_\-\/]+)['"`]/g;
  while ((m = re2.exec(html))) set.add(m[1]);
  return Array.from(set);
}

(async function main() {
  const w = {};
  new Function('window', 'console', fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8'))(w, console);
  const SITE = w.AppLinkSite;
  const pages = new Set();
  SITE.DOMAINS.forEach((d) => {
    if (d.role !== 'advertiser') return;
    pages.add(SITE.pathOf(d.parent));
    d.links.forEach((l) => pages.add(SITE.pathOf(l.href)));
  });

  console.log('页面 TTFB / 体积 / 接口耗时（base=' + BASE + '）\n');
  const rows = [];
  for (const p of Array.from(pages).sort()) {
    const html = fs.readFileSync(path.join(PUB, p.replace(/^\//, '')), 'utf8');
    // 页面引用的静态资源数（每次跳转都要重新下载）
    const assets = (html.match(/<script[^>]+src="[^"]+"/g) || []).length +
      (html.match(/<link[^>]+href="[^"]+\.css"/g) || []).length;
    const page = await timed(BASE + p);
    const apis = apisOf(html).slice(0, 6);
    const apiTimes = [];
    for (const a of apis) {
      const r = await timed(BASE + a);
      apiTimes.push({ api: a, ms: r.ms, status: r.status });
    }
    const slow = apiTimes.filter((x) => x.ms >= 800).sort((a, b) => b.ms - a.ms);
    const sumApi = apiTimes.reduce((s, x) => s + x.ms, 0);
    rows.push({ p, ttfb: page.ms, assets, sumApi, slow });
    console.log(
      String(p).padEnd(30) +
      ' TTFB ' + String(page.ms + 'ms').padEnd(8) +
      ' 资源 ' + String(assets).padEnd(4) +
      ' 接口合计 ' + String(sumApi + 'ms').padEnd(9) +
      (slow.length ? ' 慢接口: ' + slow.map((x) => x.api + '=' + x.ms + 'ms').join(', ') : '')
    );
  }
  console.log('\n—— 排行：TTFB 最慢的 5 个页面 ——');
  rows.sort((a, b) => b.ttfb - a.ttfb).slice(0, 5)
    .forEach((r) => console.log('  ' + r.p.padEnd(30) + r.ttfb + 'ms'));
  console.log('\n—— 排行：接口耗时合计最高的 5 个页面 ——');
  rows.sort((a, b) => b.sumApi - a.sumApi).slice(0, 5)
    .forEach((r) => console.log('  ' + r.p.padEnd(30) + r.sumApi + 'ms  ' +
      r.slow.map((x) => x.api + '=' + x.ms + 'ms').join(', ')));
})();
