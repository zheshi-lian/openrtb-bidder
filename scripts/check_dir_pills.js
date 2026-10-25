// 模拟 domainnav.js 的条目构建（不碰浏览器 DOM），验证每个域在【父页/子页】上
// 应该渲染出几颗 pill、分别是什么。用于回答"目录里为什么少条目"。
const path = require('path');
global.window = {};
require(path.join(__dirname, '..', 'public', 'sitemap.js'));
const SITE = global.window.AppLinkSite;

for (const p of process.argv.slice(2)) {
  const d = SITE.domainOf(p);
  if (!d) { console.log(p + ' → 不在任何域（无三级目录）'); continue; }
  const isParent = p === SITE.pathOf(d.parent);
  const items = [];
  (d.sections || []).forEach(s => items.push((isParent && !s.anchor ? '[切换]' : '[锚点]') + s.label));
  (d.links || []).forEach(l => items.push('[子页]' + l.label));
  if (!isParent && !d.oneline) items.unshift('[返回]← ' + d.label);
  console.log((p + '                        ').slice(0, 26) + ' 域=' + d.key + '（' + d.label + '）' +
    (isParent ? ' 父页' : ' 子页') + ' → ' + items.length + ' 颗');
  items.forEach(i => console.log('      · ' + i));
}
