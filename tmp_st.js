const fs = require('fs');
const st = fs.readFileSync('bp_unpacked/word/styles.xml', 'utf8');
// 提取样式 ID → 名称/字号
const re = /<w:style [^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g;
let m;
const want = ['2', '3', '4', '5', '16', '30', 'a'];
while ((m = re.exec(st))) {
  const id = m[1], body = m[2];
  if (want.indexOf(id) < 0) continue;
  const nm = (body.match(/<w:name w:val="([^"]+)"/) || [])[1] || '';
  const sz = (body.match(/<w:sz w:val="([^"]+)"/) || [])[1] || '';
  const b = /<w:b\/>/.test(body) ? 'bold' : '';
  const out = (body.match(/<w:outlineLvl w:val="([^"]+)"/) || [])[1];
  console.log('id=' + id + '  name=' + nm + '  sz=' + sz + ' ' + b + '  outline=' + (out || '-'));
}
