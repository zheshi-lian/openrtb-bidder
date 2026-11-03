// 全量版本对齐：把所有 html（根目录 + tool/ 子目录）里共享资源的 ?v= 刷成当前内容 md5 前 10 位
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const P = __dirname;
const md5 = (f) => crypto.createHash('md5').update(fs.readFileSync(path.join(P, f))).digest('hex').slice(0, 10);
const assets = {};
for (const f of fs.readdirSync(P)) if (/\.(js|css)$/.test(f) && !f.includes('备份') && !f.startsWith('_')) assets[f] = md5(f);

const htmlFiles = [];
const walk = (dir) => {
  for (const f of fs.readdirSync(dir)) {
    const fp = path.join(dir, f);
    const st = fs.statSync(fp);
    if (st.isDirectory()) walk(fp);
    else if (f.endsWith('.html') && !f.includes('备份') && !f.startsWith('_')) htmlFiles.push(fp);
  }
};
walk(P);
let files = 0, repls = 0;
for (const fp of htmlFiles) {
  let h = fs.readFileSync(fp, 'utf8');
  const before = h;
  for (const [a, cur] of Object.entries(assets)) {
    const re = new RegExp('((?:src|href)="/' + a.replace(/[.]/g, '\\.') + '\\?v=)([\\w.-]+)"', 'g');
    // ?v=stable 是 sdk_version.js 的稳定版指针（302 到当前版本），永不改写——否则升级哈希会把指针机制打回写死旧哈希
    h = h.replace(re, (m, p1, p2) => { if (p2 === cur || p2 === 'stable') return m; repls++; return p1 + cur + '"'; });
  }
  if (h !== before) { fs.writeFileSync(fp, h); files++; }
}
console.log('assets:', Object.keys(assets).length, '| files updated:', files, '| refs bumped:', repls);
