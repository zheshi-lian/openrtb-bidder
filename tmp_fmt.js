const fs = require('fs');
const s = fs.readFileSync('bp_unpacked/word/document.xml', 'utf8');
const styles = {};
const re = /<w:pStyle w:val="([^"]+)"/g;
let m;
while ((m = re.exec(s))) styles[m[1]] = (styles[m[1]] || 0) + 1;
console.log('段落样式分布: ' + JSON.stringify(styles));
console.log('总段落数: ' + (s.match(/<w:p[ >]/g) || []).length);
console.log('裸段落(无 pPr): ' + (s.match(/<w:p>\s*<w:r>/g) || []).length);
// 找出我插入的无样式段落都长什么样
const PARTS = s.split(/(<\/w:p>)/);
let bare = 0;
for (let i = 0; i < PARTS.length; i += 2) {
  const body = PARTS[i] + (PARTS[i + 1] || '');
  if (!/<w:p[ >]/.test(body)) continue;
  if (!/<w:pPr>/.test(body)) {
    bare++;
    if (bare <= 4) {
      let t = '';
      const r2 = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g; let mm;
      while ((mm = r2.exec(body))) t += mm[1];
      console.log('  裸段#' + bare + ': ' + t.slice(0, 70));
    }
  }
}
console.log('无 pPr 段落合计: ' + bare);
