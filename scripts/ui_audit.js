// 全站视觉/性能静态审计：只读，不改文件。
const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '..', 'public');
const skip = /当前版本|改前备份/;
const files = fs.readdirSync(dir).filter(f => f.endsWith('.html') && !skip.test(f)).sort();

const rows = [];
for (const f of files) {
  const html = fs.readFileSync(path.join(dir, f), 'utf8');
  const header = html.match(/<header[^>]*>([\s\S]*?)<\/header>/i);
  const headText = header ? header[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
  const dirnav = html.match(/<div[^>]*id="dirnav"[^>]*>/i);
  const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].reduce((n, m) => n + m[1].length, 0);
  const scripts = [...html.matchAll(/<script[^>]*src="([^"]+)"/gi)].map(m => m[1]);
  const inlineHandlers = (html.match(/\son(click|change|input|submit|load)="/g) || []).length;
  const inlineStyleAttrs = (html.match(/\sstyle="/g) || []).length;
  const design = /design\.css/.test(html);
  const wrap = /class="(?:[^"]*\s)?wrap(?:\s|")/.test(html) ? 'wrap' : /class="(?:[^"]*\s)?container(?:\s|")/.test(html) ? 'container' : 'NONE';
  const cf = /challenge-platform/.test(html);
  rows.push({
    file: f, kb: Math.round(html.length / 1024), design, wrap, cf,
    header: headText.slice(0, 46), dirnav: dirnav ? dirnav[0].replace(/\s+/g, ' ') : '',
    styleKB: +(styles / 1024).toFixed(1), inlineStyleAttrs, inlineHandlers,
    scripts: scripts.length, heavy: scripts.filter(s => /(nav|console_top|domainnav|sitemap|admin)\.js/.test(s)).length,
  });
}

const bad = rows.filter(r => !r.design || r.wrap === 'NONE' || r.cf || r.inlineStyleAttrs > 40);
console.log('active', rows.length, 'needs-attention', bad.length);
for (const r of bad) {
  console.log([r.file, 'design=' + r.design, 'wrap=' + r.wrap, 'cf=' + r.cf, 'styleKB=' + r.styleKB, 'inlineStyle=' + r.inlineStyleAttrs, 'dirnav=' + (r.dirnav ? 'Y' : 'N'), 'header=' + JSON.stringify(r.header)].join(' | '));
}
const summary = {
  noDesign: rows.filter(r => !r.design).map(r => r.file),
  noWrap: rows.filter(r => r.wrap === 'NONE').map(r => r.file),
  cf: rows.filter(r => r.cf).map(r => r.file),
  noHeader: rows.filter(r => !r.header).map(r => r.file),
  noDirnav: rows.filter(r => !r.dirnav).map(r => r.file),
};
console.log('\n== summary ==');
for (const k in summary) console.log(k, summary[k].length, JSON.stringify(summary[k]));
fs.writeFileSync(path.join(__dirname, 'ui_audit.json'), JSON.stringify(rows, null, 2));
