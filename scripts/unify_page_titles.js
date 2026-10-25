/* unify_page_titles.js —— 让每个控制台页的【页面主标题 = 它在目录里的名字】
 *
 * 为什么：三级目录里的 pill 是用户记住的入口名。点进去页面写着另一个词
 *   （pill 叫「结算报表」、页面写着「结算报表（平台对账口径）」；
 *    pill 叫「广告系列 Campaigns」、页面写着「广告系列 Campaigns（建计划 / 预算出价 / 定向 / 创意组）」），
 *   用户第一反应是"我是不是点错了"，然后退回去重找 —— 信息架构最典型的失效。
 *   sitemap.js 是导航唯一真源，所以让页面去对齐它，而不是反过来改 pill。
 *
 * 顺带清理（同属"页头不该有的东西"）：
 *   - 主标题里的 emoji（🛡️ 🤝 🎫 🌊 等）：控制台页头里混 emoji 会让一排标题长短不齐、看着不像同一套
 *   - 主标题里括起来的补充说明：那属于 hint，不是标题
 *   - 保留 <span class="badge"> / <span class="tag"> —— 那是状态标记，不是标题的一部分
 *
 * 用法： node scripts/unify_page_titles.js [--apply]
 *        不带 --apply = 只打印将要做的改动；带 --apply 才落盘（自动备份 *_改前备份_20261021.html）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');
const APPLY = process.argv.includes('--apply');

const SITE = (function () {
  const w = {};
  new Function('window', 'console', fs.readFileSync(path.join(PUB, 'sitemap.js'), 'utf8'))(w, console);
  return w.AppLinkSite;
})();

// 页面在目录里的名字：先查 links（命中就是 pill 名），再查父页（父页不在 links 时 = 域 label）
function navNameOf(file) {
  const p = '/' + file;
  for (const d of SITE.DOMAINS) {
    for (const l of d.links) if (SITE.pathOf(l.href) === p) return l.label;
  }
  for (const d of SITE.DOMAINS) {
    if (SITE.pathOf(d.parent) === p) return d.label;
  }
  return null;
}

// 主标题里的附加标记（badge / tag），这些要保留
const MARK_RE = /\s*<span class="(?:badge|tag)"[^>]*>[\s\S]*?<\/span>/g;

const files = fs.readdirSync(PUB)
  .filter(f => f.endsWith('.html') && !f.includes('备份'))
  .filter(f => /console_top\.js/.test(fs.readFileSync(path.join(PUB, f), 'utf8')))
  .sort();

let changed = 0, skipped = 0, noHeader = [];
const plan = [];

for (const f of files) {
  const p = path.join(PUB, f);
  const src = fs.readFileSync(p, 'utf8');
  const nav = navNameOf(f);
  if (!nav) { skipped++; continue; }

  const hm = src.match(/<header[^>]*>([\s\S]*?)<\/header>/);
  if (!hm) { noHeader.push(f); continue; }

  const bm = hm[1].match(/<b>([\s\S]*?)<\/b>/);
  if (!bm) { noHeader.push(f + '（<header> 里没有 <b>）'); continue; }

  const marks = (bm[1].match(MARK_RE) || []).join('');
  const plain = bm[1].replace(MARK_RE, '');
  // 去掉 emoji 与括号补充说明后剩下的，才是"主标题的正文"
  const core = plain
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/（[^）]*）/g, '')
    .replace(/\([^)]*\)/g, '')
    .trim();

  // 不仅要比"正文一致"，还要把正文之外的 emoji / 括号补充 / 多余字词一并清掉：
  // 「结算报表（平台对账口径）」的正文已经等于导航名，但括号里那截属于说明，
  // 留在标题里就是"每页标题长短不一 + 补充说明挤进标题"。
  if (bm[1] === nav) { skipped++; continue; }
  if (core !== nav && !plain.trim()) { skipped++; continue; }

  const newB = '<b>' + nav + marks + '</b>';

  // title：若不包含导航名，则把第一个 " · " 前的部分换成导航名
  let newSrc = src;
  const tm = src.match(/<title>([^<]*)<\/title>/);
  let titleAct = null;
  if (tm && tm[1].indexOf(nav) < 0) {
    const parts = tm[1].split(' · ');
    const newTitle = (parts.length > 1) ? (nav + ' · ' + parts.slice(1).join(' · ')) : nav;
    if (newTitle !== tm[1]) {
      newSrc = newSrc.replace(/<title>[^<]*<\/title>/, '<title>' + newTitle + '</title>');
      titleAct = tm[1] + '  ->  ' + newTitle;
    }
  }

  newSrc = newSrc.replace(/<header([^>]*)>([\s\S]*?)<\/header>/, (mm, attrs, inner) =>
    '<header' + attrs + '>' + inner.replace(/<b>[\s\S]*?<\/b>/, newB) + '</header>');

  plan.push([f, core, nav, titleAct, bm[1].trim()]);
  if (APPLY && newSrc !== src) {
    const bak = path.join(PUB, f.replace('.html', '_改前备份_20261021.html'));
    if (!fs.existsSync(bak)) fs.copyFileSync(p, bak);
    fs.writeFileSync(p, newSrc);
  }
  changed++;
}

plan.forEach(([f, core, nav, titleAct, raw]) => {
  console.log('\n' + f);
  console.log('   主标题: ' + JSON.stringify(core) + '  ->  ' + JSON.stringify(nav) + (raw !== core ? '   (原文: ' + JSON.stringify(raw) + ')' : ''));
  if (titleAct) console.log('   title : ' + titleAct);
});

if (noHeader.length) {
  console.log('\n无 <header>（需单独处理）:');
  noHeader.forEach(x => console.log('   - ' + x));
}

console.log('\n' + (APPLY ? '[APPLY] 已落盘' : '[DRY-RUN]') + '  主标题统一: ' + changed + ' 页，已一致: ' + skipped + ' 页');
process.exit(0);
