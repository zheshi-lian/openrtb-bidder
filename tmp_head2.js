const fs = require('fs');
const s = fs.readFileSync('bp_unpacked/word/document.xml', 'utf8');
const i = s.indexOf('<w:body>');
console.log('<w:body> 位于: ' + i);
console.log('--- body 之后 900 字符 ---');
console.log(s.slice(i, i + 900));
