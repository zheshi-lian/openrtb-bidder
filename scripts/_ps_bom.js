// scripts/_ps_bom.js — 给 .ps1 补 UTF-8 BOM（Windows PowerShell 5.1 把无 BOM 的 UTF-8 当 ANSI 读，中文会破坏字符串）
'use strict';
const fs = require('fs');
for (const f of process.argv.slice(2)) {
  const b = fs.readFileSync(f);
  if (b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF) { console.log(f + ' 已有 BOM'); continue; }
  fs.writeFileSync(f, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), b]));
  console.log(f + ' 已补 BOM');
}
