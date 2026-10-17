// 修复：把被误删的 <w:document> 根元素首尾包回去
const fs = require('fs');
const { execSync } = require('child_process');
const SRC = 'C:\\Users\\Administrator\\Downloads\\AppLink_BP_v4.0_路演版.docx';
const tmp = 'tmp_w_' + Date.now();
fs.mkdirSync(tmp, { recursive: true });
execSync(`tar -xf "${SRC}" -C "${tmp}"`, { stdio: 'ignore' });
const orig = fs.readFileSync(tmp + '/word/document.xml', 'utf8');
execSync(`powershell -NoProfile -Command "Remove-Item -Recurse -Force '${tmp}'"`, { stdio: 'ignore' });

const headEnd = orig.indexOf('<w:p');
const head = orig.slice(0, headEnd);            // <w:document ...><w:body>...
const tailStart = orig.lastIndexOf('</w:p>') + '</w:p>'.length;
const tail = orig.slice(tailStart);              // </w:body></w:document>（含 sectPr）
console.log('head 长度: ' + head.length + '  tail 长度: ' + tail.length);
console.log('head 末尾: ' + JSON.stringify(head.slice(-60)));
console.log('tail 开头: ' + JSON.stringify(tail.slice(0, 80)));

const F = 'bp_unpacked/word/document.xml';
let body = fs.readFileSync(F, 'utf8');
if (body.indexOf('<w:document') === 0) { console.log('已有根元素，跳过'); process.exit(0); }
fs.writeFileSync(F, head + body + tail);
console.log('已包裹，新长度: ' + (head.length + body.length + tail.length));
