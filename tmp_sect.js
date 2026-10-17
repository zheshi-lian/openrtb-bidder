const fs = require('fs');
const { execSync } = require('child_process');
const SRC = 'C:\\Users\\Administrator\\Downloads\\AppLink_BP_v3.1_路演版 (1).docx';
const tmp = 'tmp_w3_' + Date.now();
fs.mkdirSync(tmp, { recursive: true });
execSync(`tar -xf "${SRC}" -C "${tmp}"`, { stdio: 'ignore' });
const o = fs.readFileSync(tmp + '/word/document.xml', 'utf8');
const i = o.indexOf('<w:sectPr');
console.log('v3.1 含 sectPr: ' + (i >= 0));
if (i >= 0) {
  const j = o.indexOf('</w:sectPr>', i) + '</w:sectPr>'.length;
  const sect = o.slice(i, j);
  console.log('sectPr 长度: ' + sect.length);
  console.log(sect.slice(0, 300));
  const F = 'bp_unpacked/word/document.xml';
  let cur = fs.readFileSync(F, 'utf8');
  cur += sect + '</w:body></w:document>';
  fs.writeFileSync(F, cur);
  console.log('\n已补 sectPr + 闭合标签，新长度: ' + cur.length);
}
execSync(`powershell -NoProfile -Command "Remove-Item -Recurse -Force '${tmp}'"`, { stdio: 'ignore' });
