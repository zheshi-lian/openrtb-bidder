// build_sitemap_split.js — derives small per-section sitemaps + a sitemap index from public/sitemap.xml.
// Usage: node build_sitemap_split.js <repoDir>
// Leaves public/sitemap.xml untouched (other scripts read it); writes:
//   public/sitemap-core.xml, public/sitemap-tools.xml, public/sitemap-toys.xml, public/sitemap-index.xml
const fs = require('fs');
const path = require('path');
const repo = process.argv[2];
const pub = path.join(repo, 'public');
const SITE = 'https://www.dellai.xyz/';
const CRLF = '\r\n';

const read = f => fs.readFileSync(path.join(pub, f), 'utf8');
const write = (f, text) => fs.writeFileSync(path.join(pub, f), Buffer.from(text, 'utf8'));
const locs = xml => [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
const maxLastmod = xml => locs.length && (xml.match(/<lastmod>(\d{4}-\d{2}-\d{2})/g) || []).map(s => s.slice(9)).sort().pop() || new Date().toISOString().slice(0, 10);

const main = read('sitemap.xml');
const blocks = [...main.matchAll(/<url>[\s\S]*?<\/url>/g)].map(m => m[0].replace(/\r\n/g, '\n').trim());
if (blocks.length !== 80) throw new Error('expected 80 <url> blocks in sitemap.xml, found ' + blocks.length);
const blockLoc = b => b.match(/<loc>([^<]+)<\/loc>/)[1].trim();

// 1-based positions in the original file order. Positions 27-30 (insights), 31-36 excluded here only
// where another sitemap already carries the URL, 37-39+41 (guide/ai-*), 42 (ai-native-guide), 52-77
// (tool/astro, en/horoscope) are owned by the existing sub-sitemaps. sitemap-guides.xml carries
// ai-native-guide.html but NOT ai-tool-monetization.html (verified against the file, not assumed).
const groups = {
  'sitemap-core.xml': [...range(1, 19)],
  'sitemap-pages.xml': [...range(20, 26), 40, ...range(43, 51), ...range(78, 80)],
  'sitemap-toys.xml': [...range(31, 36)],
};
function range(a, b) { const r = []; for (let i = a; i <= b; i++) r.push(i); return r; }

const header = '<?xml version="1.0" encoding="UTF-8"?>' + CRLF + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + CRLF;
const written = {};
for (const [file, positions] of Object.entries(groups)) {
  const entries = positions.map(p => blocks[p - 1].split('\n').join(CRLF));
  const text = header + entries.join(CRLF) + CRLF + '</urlset>' + CRLF;
  write(file, text);
  written[file] = text;
}

const children = [...Object.keys(groups), 'sitemap-guides.xml', 'sitemap-insights.xml', 'tool/astro/sitemap.xml', 'en/horoscope/sitemap.xml'];
// 2026-12-25 增量分片（181 个星座×主题长尾页，由 build_fortune_pages.js 生成）：
// 不计入下方「与 5 个 legacy 完全一致」的覆盖自检，仅在索引与 robots 中登记。
const extraChildren = fs.existsSync(path.join(pub, 'sitemap-fortune.xml')) ? ['sitemap-fortune.xml'] : [];
let index = '<?xml version="1.0" encoding="UTF-8"?>' + CRLF + '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' + CRLF;
for (const c of [...children, ...extraChildren]) {
  const xml = written[c] || read(c);
  index += '  <sitemap>' + CRLF + '    <loc>' + SITE + c + '</loc>' + CRLF + '    <lastmod>' + maxLastmod(xml) + '</lastmod>' + CRLF + '  </sitemap>' + CRLF;
}
index += '</sitemapindex>' + CRLF;
write('sitemap-index.xml', index);

// Verification: the 7 children must cover exactly the same URL set as the 5 legacy sitemaps, with no duplicates among children.
const legacy = new Set(['sitemap.xml', 'sitemap-guides.xml', 'sitemap-insights.xml', 'tool/astro/sitemap.xml', 'en/horoscope/sitemap.xml'].flatMap(f => locs(read(f))));
const seen = new Map();
for (const c of children) for (const u of locs(written[c] || read(c))) seen.set(u, (seen.get(u) || 0) + 1);
const dups = [...seen].filter(([, n]) => n > 1).map(([u]) => u);
const missing = [...legacy].filter(u => !seen.has(u));
const extra = [...seen.keys()].filter(u => !legacy.has(u));
console.log('legacy unique URLs: ' + legacy.size + '   children cover: ' + seen.size);
console.log('duplicates across children: ' + dups.length + (dups.length ? ' ' + dups.join(' ') : ''));
console.log('missing from children: ' + missing.length + (missing.length ? ' ' + missing.join(' ') : ''));
console.log('not in legacy set: ' + extra.length + (extra.length ? ' ' + extra.join(' ') : ''));
for (const f of [...children, ...extraChildren, 'sitemap-index.xml']) console.log(f.padEnd(28) + ' ' + fs.statSync(path.join(pub, f)).size + ' bytes   urls=' + (written[f] ? locs(written[f]).length : locs(read(f)).length));
if (dups.length || missing.length || extra.length) process.exit(2);
