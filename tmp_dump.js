const fs = require('fs');
const s = fs.readFileSync('bp_unpacked/word/document.xml', 'utf8');
const h = s.indexOf('<w:t>进入下一阶段的条件</w:t>');
console.log('位置: ' + h);
console.log('--- 向前 1200 字符 ---');
console.log(s.slice(h - 1200, h + 120));
