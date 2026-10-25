// 页面结构探针：打印给定页面的导航/卡片/选项卡事实，用于定位"目录少条目""页内 tab 未三级化"
// 用法：node scripts/page_probe.js analytics.html adv-report.html ...
const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');

for (const name of process.argv.slice(2)) {
  const p = path.join(PUB, name.endsWith('.html') ? name : name + '.html');
  if (!fs.existsSync(p)) { console.log('✗ 不存在 ' + name); continue; }
  const s = fs.readFileSync(p, 'utf8');
  const cards = (s.match(/id="card-[a-z-]+"/g) || []).map(x => x.slice(4, -1));
  const secIds = (s.match(/id="sec-[a-z-]+"/g) || []).map(x => x.slice(4, -1));
  console.log('=== ' + name + ' ===');
  console.log('  #dirnav        :', s.indexOf('id="dirnav"') >= 0);
  console.log('  design.css     :', s.indexOf('design.css') >= 0);
  console.log('  footer.js      :', s.indexOf('footer.js') >= 0);
  console.log('  class="tabs"   :', (s.match(/class="[^"]*\btabs\b[^"]*"/g) || []).join(', ') || '—');
  console.log('  class="ct-*"   :', (s.match(/class="ct-[a-z-]+"/g) || []).slice(0, 6).join(', ') || '—');
  console.log('  card ids       :', cards.join(' ') || '—');
  console.log('  sec ids        :', secIds.join(' ') || '—');
  // 页内 tab 切换的典型写法
  const tabFns = (s.match(/function\s+(\w*[Tt]ab\w*)\s*\(/g) || []).map(x => x.replace(/function\s+/, '').replace(/\s*\($/, ''));
  console.log('  tab 函数        :', [...new Set(tabFns)].join(' ') || '—');
  const showFns = (s.match(/\.style\.display\s*=\s*['"]?(none|''|block|flex)/g) || []).length;
  console.log('  display 切换次数:', showFns);
}
