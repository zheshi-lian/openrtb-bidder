// 把每日运势 URL 并入 public/sitemap.xml（幂等，可重复运行）
// 用法：在仓库根目录执行  node add-fortune-sitemap.js
const fs = require('fs');
const path = require('path');
const file = path.join(process.cwd(), 'public', 'sitemap.xml');
let xml = fs.readFileSync(file, 'utf8');
const signs = ['aries','taurus','gemini','cancer','leo','virgo','libra','scorpio','sagittarius','capricorn','aquarius','pisces'];
const topics = ['today','week','month','career','love','money','study','health','social','lucky','rising','aspect','compat','yearly','action'];
const urls = ['https://www.dellai.xyz/daily-fortune.html', 'https://www.dellai.xyz/fortune/index.html'];
for (const s of signs) for (const t of topics) urls.push(`https://www.dellai.xyz/fortune/${s}/${t}.html`);
let added = 0;
const entries = [];
for (const u of urls) {
  if (!xml.includes(u)) { entries.push(`  <url><loc>${u}</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`); added++; }
}
if (added === 0) { console.log('sitemap 已包含全部 fortune URL，无需修改'); process.exit(0); }
fs.copyFileSync(file, file + '.bak');
xml = xml.replace('</urlset>', entries.join('\n') + '\n</urlset>');
fs.writeFileSync(file, xml);
console.log(`已加入 ${added} 条 fortune URL，备份在 sitemap.xml.bak`);
