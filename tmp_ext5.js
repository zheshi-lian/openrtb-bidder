const fs = require('fs');
const s = fs.readFileSync('bp_unpacked/word/document.xml', 'utf8');
const a = s.indexOf('5. 冷启动');
const b = s.indexOf('6. 产品：一个账户');
console.log('§5 区域: ' + a + ' → ' + b + '  长度 ' + (b - a));
const region = s.slice(a, b);
// 只取文本
const texts = [];
const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
let m;
while ((m = re.exec(region))) texts.push(m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
console.log('\n--- §5 全部文本（按顺序）---');
texts.forEach((t, i) => console.log('[' + i + '] ' + t.slice(0, 90)));
