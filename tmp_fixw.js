// 修正新插入 3 行的列宽（此前误取了上一个表的值）
const fs = require('fs');
const F = 'bp_unpacked/word/document.xml';
let s = fs.readFileSync(F, 'utf8');

// 从真正包含"进入下一阶段的条件"的那个 <w:tr> 里取列宽
const h = s.indexOf('<w:t>进入下一阶段的条件</w:t>');
const trStart = s.lastIndexOf('<w:tr>', h);
const trEnd = s.indexOf('</w:tr>', h) + '</w:tr>'.length;
const row = s.slice(trStart, trEnd);
const widths = [];
const wre = /<w:tcW\s+w:w="(\d+)"\s+w:type="dxa"\s*\/>/g;
let m;
while ((m = wre.exec(row))) widths.push(m[1]);
console.log('正确表头列宽 (' + widths.length + ' 列): ' + widths.join(', '));
if (widths.length !== 5) { console.log('✗ 列数异常'); process.exit(1); }

// 找我插入的 3 行（含"第一段 · 验证"等），逐行替换 tcW
const markers = ['第一段 · 验证', '第二段 · 扩量', '第三段 · 飞轮'];
let fixed = 0;
markers.forEach(mk => {
  const i = s.indexOf('<w:t>' + mk + '</w:t>');
  if (i < 0) { console.log('  ✗ 找不到 ' + mk); return; }
  const rs = s.lastIndexOf('<w:tr>', i);
  const re = s.indexOf('</w:tr>', i) + '</w:tr>'.length;
  let r = s.slice(rs, re);
  let k = 0;
  r = r.replace(/<w:tcW\s+w:w="\d+"\s+w:type="dxa"\s*\/>/g, () => '<w:tcW w:w="' + widths[k++] + '" w:type="dxa"/>');
  if (k === 5) { s = s.slice(0, rs) + r + s.slice(re); fixed++; console.log('  ✓ ' + mk + ' 列宽已修正'); }
  else console.log('  ✗ ' + mk + ' 单元格数 ' + k);
});
fs.writeFileSync(F, s);
console.log('\n修正 ' + fixed + ' 行');
const s2 = fs.readFileSync(F, 'utf8');
console.log('tc 平衡: ' + ((s2.match(/<w:tc[ >]/g) || []).length === (s2.match(/<\/w:tc>/g) || []).length ? '✓' : '✗'));
