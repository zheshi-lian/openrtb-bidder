// 平台全站体检 v3：结构 / 语法 / 版本一致性 / 链接 / SEO / 口径 / 孤儿
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = __dirname;
const UP = path.join(P, '..');
const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(path.join(P, f))).digest('hex').slice(0, 10);

const pages = fs.readdirSync(P).filter(f => f.endsWith('.html') && !f.includes('备份') && !f.startsWith('_'));
const assets = fs.readdirSync(P).filter(f => /\.(js|css)$/.test(f) && !f.includes('备份') && !f.startsWith('_'));
const assetHash = {}; assets.forEach(a => assetHash[a] = md5(a));

const serverCode = fs.readFileSync(path.join(UP, 'server.js'), 'utf8')
  + fs.readdirSync(UP).filter(f => /^routes_.*\.js$/.test(f)).map(f => fs.readFileSync(path.join(UP, f), 'utf8')).join('');
let allHtml = pages.map(p => fs.readFileSync(path.join(P, p), 'utf8')).join('\n');
const TOOL = path.join(P, 'tool');
if (fs.existsSync(TOOL)) for (const f of fs.readdirSync(TOOL)) {
  const fp = path.join(TOOL, f);
  if (fs.statSync(fp).isFile() && f.endsWith('.html')) allHtml += fs.readFileSync(fp, 'utf8');
}
const allRefText = allHtml + serverCode + fs.readFileSync(path.join(P, 'sitemap.js'), 'utf8')
  + fs.readFileSync(path.join(P, 'nav.js'), 'utf8') + fs.readFileSync(path.join(P, 'footer.js'), 'utf8');

const issues = [];
for (const pg of pages) {
  const h = fs.readFileSync(path.join(P, pg), 'utf8');
  const bad = (t, d) => issues.push(`[${pg}] ${t}: ${d}`);
  const cnt = (re) => (h.match(re) || []).length;

  if (cnt(/<body[ >]/g) !== 1) bad('结构', '<body> ×' + cnt(/<body[ >]/g));
  if (cnt(/<\/html>/g) !== 1) bad('结构', '</html> ×' + cnt(/<\/html>/g));
  if (cnt(/<head[ >]/g) !== 1 || cnt(/<\/head>/g) !== 1) bad('结构', `<head> ${cnt(/<head[ >]/g)}/${cnt(/<\/head>/g)}`);

  [...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].forEach((m, i) => {
    try { new Function(m[1]); } catch (e) { bad('JS语法', `inline#${i} ${e.message.slice(0, 80)}`); }
  });

  for (const m of h.matchAll(/(?:src|href)="\/([^"]+\.(?:js|css))(?:\?v=([\w.-]+))?"/g)) {
    const file = m[1], v = m[2];
    if (!assetHash[file]) {
      if (!/^\/(vendor|sdk-files|ms)\//.test('/' + file)) bad('资源缺失', '/' + file);
      continue;
    }
    // ?v=stable 是稳定版指针（server.js 302 到当前版本），不参与哈希比对
    if (v && v !== 'stable' && v !== assetHash[file]) bad('版本过期', `${file} 引用=${v} 当前=${assetHash[file]}`);
  }

  for (const m of h.matchAll(/href="(\/[^"#?]*?\.html)(?:[?#][^"]*)?"/g)) {
    if (!fs.existsSync(path.join(P, m[1].slice(1)))) bad('死链', m[1]);
  }

  const ns = h.indexOf('sitemap.js?v='), nn = h.indexOf('nav.js?v=');
  if (nn >= 0 && ns > nn) bad('加载顺序', 'nav.js 先于 sitemap.js');

  const noindexed = /<meta name="robots" content="noindex">/.test(h);
  if (!noindexed && !/<meta name="description" /.test(h)) bad('SEO', '缺 meta description');
  if (/无人值守(投放|完成)|30\s*秒全自动/.test(h) && !/smb/i.test(pg)) bad('口径', '含投放承诺式「无人值守/30秒全自动」');
}
// 孤儿页（rw-unlock-test = 内部测试页，已 noindex，刻意不入导航）
const KNOWN_INTERNAL = ['rw-unlock-test.html'];
for (const pg of pages) {
  if (['login.html', 'register.html', 'forgot.html', 'home.html', 'index.html'].includes(pg)) continue;
  if (KNOWN_INTERNAL.includes(pg)) continue;
  if (!allRefText.includes('/' + pg)) issues.push(`[孤儿页] ${pg} 无任何引用（页面/导航/服务端）`);
}
for (const a of assets) if (!allRefText.includes(a) && !allHtml.includes(a) && a !== 'omid_verify.js') issues.push(`[孤儿资源] ${a}`); // omid_verify.js 经 .env OMID_JS 在曝光时下发

console.log('pages:', pages.length, '| assets:', assets.length, '| issues:', issues.length);
issues.forEach(i => console.log(' -', i));
