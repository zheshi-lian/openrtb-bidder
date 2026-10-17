const fs = require('fs');
const s = fs.readFileSync('bp_unpacked/word/document.xml', 'utf8');
// 统计 tc 开闭
const open = (s.match(/<w:tc>/g) || []).length + (s.match(/<w:tc [^>]*>/g) || []).length;
const close = (s.match(/<\/w:tc>/g) || []).length;
console.log('<w:tc> 开: ' + open + '  闭: ' + close + '  差: ' + (open - close));
const to = (s.match(/<w:tbl>/g) || []).length, tc2 = (s.match(/<\/w:tbl>/g) || []).length;
console.log('<w:tbl> 开: ' + to + '  闭: ' + tc2);
const tr = (s.match(/<w:tr[ >]/g) || []).length, trc = (s.match(/<\/w:tr>/g) || []).length;
console.log('<w:tr> 开: ' + tr + '  闭: ' + trc);
// 找第一个不匹配处：逐段追踪 tc 深度
const PARTS = s.split(/(<\/w:p>)/);
let depth = 0;
for (let i = 0; i < PARTS.length; i += 2) {
  const b = PARTS[i] + (PARTS[i + 1] || '');
  const o = (b.match(/<w:tc[ >]/g) || []).length;
  const c = (b.match(/<\/w:tc>/g) || []).length;
  depth += o - c;
  if (depth < 0) { console.log('第 ' + i + ' 段出现负深度'); break; }
}
console.log('最终 tc 深度: ' + depth);
// 输出冷启动表附近
const k = s.indexOf('第一段 · 验证');
if (k > 0) console.log('\n--- 新表附近 900 字符 ---\n' + s.slice(k - 900, k + 500));
