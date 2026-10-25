// 校验 sitemap.js 里登记的 sections 锚点是否真实存在于父页 DOM
// 漏登记/错登记会让三级目录的"页内分区"pill 点了不动（domainnav 会降级成父页链接）。
const fs = require('fs');
const path = require('path');
global.window = {};
require(path.join(__dirname, '..', 'public', 'sitemap.js'));
const SITE = global.window.AppLinkSite;

const PUB = path.join(__dirname, '..', 'public');
const bad = [];
for (const d of SITE.DOMAINS) {
  const page = SITE.pathOf(d.parent).slice(1);
  const p = path.join(PUB, page);
  if (!fs.existsSync(p)) { bad.push('缺父页文件 ' + page); continue; }
  const s = fs.readFileSync(p, 'utf8');
  for (const sec of (d.sections || [])) {
    if (s.indexOf('id="' + sec.id + '"') < 0) {
      bad.push('[' + d.key + '] section ' + sec.id + ' 在 ' + page + ' 中不存在');
    }
  }
  for (const l of (d.links || [])) {
    const lp = SITE.pathOf(l.href).slice(1);
    if (!fs.existsSync(path.join(PUB, lp))) bad.push('[' + d.key + '] link ' + lp + ' 文件不存在');
  }
}
if (bad.length) { bad.forEach(b => console.log('✗ ' + b)); console.log('\n共 ' + bad.length + ' 处不一致'); }
else console.log('\n全部 sections 锚点与 links 文件均真实存在');
