const fs = require('fs');
const s = fs.readFileSync('bp_unpacked/word/document.xml', 'utf8');
let depth = 0;
const re = /<w:tbl>|<\/w:tbl>/g;
let m, last = -1;
while ((m = re.exec(s))) {
  if (m[0] === '<w:tbl>') depth++;
  else depth--;
  if (depth < 0) { console.log('多余的 </w:tbl> 位于 ' + m.index); last = m.index; break; }
  if (depth === 0) last = m.index;
}
console.log('最终深度: ' + depth);
if (last >= 0) {
  console.log('\n--- 该位置前后 400 字符 ---');
  console.log(s.slice(last - 400, last + 200));
}
