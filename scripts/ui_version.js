/* 给本地静态资源引用加内容哈希：/design.css -> /design.css?v=ab12cd34
 * 只改 HTML 里的 src/href；内容一变哈希就变，配合服务端 immutable 缓存，
 * 既能让浏览器/CDN 长期缓存，又不会出现"改了前端还在跑旧代码"。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const pub = path.join(__dirname, '..', 'public');
const EXTS = new Set(['.css', '.js', '.mjs', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.woff', '.woff2', '.ttf']);
const hashes = new Map();

for (const f of fs.readdirSync(pub)) {
  const ext = path.extname(f).toLowerCase();
  if (!EXTS.has(ext)) continue;
  const buf = fs.readFileSync(path.join(pub, f));
  hashes.set('/' + f, crypto.createHash('md5').update(buf).digest('hex').slice(0, 10));
}

let files = 0, refs = 0;
for (const f of fs.readdirSync(pub)) {
  if (!f.endsWith('.html') || /改前备份|当前版本/.test(f)) continue;
  const full = path.join(pub, f);
  let s = fs.readFileSync(full, 'utf8');
  const before = s;
  s = s.replace(/\b(src|href)="(\/[^"?#]+)(\?[^"#]*)?"/g, (m, attr, p, q) => {
    const h = hashes.get(p);
    if (!h) return m;
    if (/^\/(vendor|api|cdn-cgi|landing|sdk-files)\//.test(p)) return m;
    let query = q ? q.replace(/^\?/, '') : '';
    query = query.split('&').filter(x => x && !/^v=/.test(x)).join('&');
    refs++;
    return attr + '="' + p + '?v=' + h + (query ? '&' + query : '') + '"';
  });
  if (s !== before) { fs.writeFileSync(full, s, 'utf8'); files++; }
}
console.log({ assets: hashes.size, htmlFiles: files, refs });
