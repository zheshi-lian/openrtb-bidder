// 修复冷启动三阶段表：把我误插入单元格内部的段落取出，建成规范的 <w:tr> 行
const fs = require('fs');
const F = 'bp_unpacked/word/document.xml';
let s = fs.readFileSync(F, 'utf8');
const esc = (s2) => String(s2).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// 1) 取出表头单元格宽度
const hdr = s.indexOf('<w:t>进入下一阶段的条件</w:t>');
const tblStart = s.lastIndexOf('<w:tbl>', hdr);
const tblEnd = s.indexOf('</w:tbl>', hdr) + '</w:tbl>'.length;
const widths = [];
const wre = /<w:tcW w:w="(\d+)" w:type="dxa"\/>/g;
let m;
const hdrRowEnd = s.indexOf('</w:tr>', hdr);
const hdrRow = s.slice(tblStart, hdrRowEnd);
while ((m = wre.exec(hdrRow))) widths.push(m[1]);
console.log('表头列宽: ' + widths.join(', '));
if (widths.length < 5) { console.log('✗ 列宽不足，终止'); process.exit(1); }

// 2) 删除误插入在该单元格内的 15 个裸段落
const cellStart = s.lastIndexOf('<w:tc>', hdr);
const cellEnd = s.indexOf('</w:tc>', hdr) + '</w:tc>'.length;
let cell = s.slice(cellStart, cellEnd);
const before = (cell.match(/<w:p><w:pPr\/>/g) || []).length;
cell = cell.replace(/<w:p><w:pPr\/><w:r><w:t xml:space="preserve">[\s\S]*?<\/w:t><\/w:r><\/w:p>/g, '');
const after = (cell.match(/<w:p><w:pPr\/>/g) || []).length;
console.log('单元格内裸段落: ' + before + ' → ' + after);
s = s.slice(0, cellStart) + cell + s.slice(cellEnd);

// 3) 在 </w:tbl> 前插入规范的 3 行
const rows = [
  ['第一段 · 验证', '0–3 个月', '外部交易所采买 + 3–5 家种子客户', '种子客户（免费包 + 创始人 1v1 复盘）', '3–5 家拿到报告并认可"改变了决策"'],
  ['第二段 · 扩量', '3–9 个月', '种子客户接入 SDK 成为媒体 + 外部采买', '情报工具带来的精准线索自动转化', '线索→注册转化可度量；自有流量占展示 ≥ 20%'],
  ['第三段 · 飞轮', '9–18 个月', '双角色网络 + 外部 DSP 规模参拍', '持续投放 + 互推交换 + 收益转额度', '模型经 finetune 后 AUC 提升；月消耗 ¥1,000 万'],
];
function tc(w, text, bold) {
  const rPr = bold ? '<w:rPr><w:b/><w:sz w:val="18"/></w:rPr>' : '<w:rPr><w:sz w:val="18"/></w:rPr>';
  return `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/></w:tcPr>`
    + `<w:p><w:pPr><w:spacing w:after="20" w:line="276" w:lineRule="auto"/></w:pPr>`
    + `<w:r>${rPr}<w:t>${esc(text)}</w:t></w:r></w:p></w:tc>`;
}
let trs = '';
rows.forEach(r => { trs += '<w:tr>' + r.map((c, i) => tc(widths[i], c, i === 0)).join('') + '</w:tr>'; });

// 重新定位 </w:tbl>（前面已改动）
const hdr2 = s.indexOf('<w:t>进入下一阶段的条件</w:t>');
const tblEnd2 = s.indexOf('</w:tbl>', hdr2);
s = s.slice(0, tblEnd2) + trs + s.slice(tblEnd2);
fs.writeFileSync(F, s);

// 4) 校验
const s2 = fs.readFileSync(F, 'utf8');
const open = (s2.match(/<w:tc[ >]/g) || []).length, close = (s2.match(/<\/w:tc>/g) || []).length;
console.log('\n校验 <w:tc>: ' + open + ' 开 / ' + close + ' 闭 ' + (open === close ? '✓' : '✗'));
console.log('校验 <w:tr>: ' + (s2.match(/<w:tr[ >]/g) || []).length + ' / ' + (s2.match(/<\/w:tr>/g) || []).length);
console.log('单元格内残留裸段落: ' + (s2.slice(s2.indexOf('<w:t>进入下一阶段的条件'), s2.indexOf('</w:tc>', s2.indexOf('<w:t>进入下一阶段的条件'))).match(/<w:pPr\/>/g) || []).length);
