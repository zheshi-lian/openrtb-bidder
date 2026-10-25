/* build_nav_bundle.js —— 把顺序固定的导航三件套合并成一个文件
 *
 * 为什么：每个控制台页都要按 sitemap → console_top → domainnav 的顺序加载 3 个脚本。
 *   本地这 3 个 RTT 是 0ms，但公网（尤其跨洋）一跳就是 ~200ms，
 *   3 个串行/半并行的请求就是首屏 400~600ms 的一部分 —— 而它们内容高度固定、
 *   改动频率极低，完全没必要每次都分三趟拿。
 *   合并后：3 个请求 → 1 个。
 *
 * ⚠ 为什么不改成 max-age 缓存：
 *   全站静态资源早已刻意用 no-cache（保留 ETag）+ 页面改动即时生效。
 *   曾经就是因为缓存导致"用户跑着旧前端代码"，才把 max-age 去掉的 —— 不能走回头路。
 *   减少【请求个数】是既保即时生效、又提速的唯一办法。
 *
 * ⚠ 三件套都是 IIFE 包裹（都以 })(); 结尾），各自作用域独立，可以直接拼接。
 *   顺序不能变：console_top / domainnav 都要读 sitemap.js 挂上的 window.AppLinkSite。
 *
 * 用法： node scripts/build_nav_bundle.js           # 只生成 public/nav-bundle.js
 *        node scripts/build_nav_bundle.js --apply   # 生成 + 把各页三行引用换成一行（自动备份）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const PUB = path.join(__dirname, '..', 'public');
const APPLY = process.argv.includes('--apply');

const PARTS = ['sitemap.js', 'console_top.js', 'domainnav.js'];
const OUT = 'nav-bundle.js';

// ── 生成合并包 ──────────────────────────────────────────────────────
const banner = `/* ${OUT} —— 全站导航三件套合并包（自动生成，不要手改）
 *
 * 由 scripts/build_nav_bundle.js 按 ${PARTS.join(' → ')} 的顺序拼接生成。
 * 三个源文件各自是 IIFE，作用域独立；顺序不能变 ——
 * console_top / domainnav 都要读 sitemap.js 挂上的 window.AppLinkSite。
 *
 * 为什么合并：这三个脚本被 50+ 个控制台页按固定顺序加载，本地 3 个 RTT 是 0ms，
 * 公网跨洋一跳 ~200ms，就是首屏几百毫秒的一部分。合并后 3 个请求变 1 个。
 * 改了任何一个源文件，重跑： node scripts/build_nav_bundle.js
 */
`;

const chunks = PARTS.map((name, i) => {
  const body = fs.readFileSync(path.join(PUB, name), 'utf8').trim();
  return `\n/* ===== ${i + 1}/${PARTS.length}  ${name} ===== */\n${body}\n`;
});

fs.writeFileSync(path.join(PUB, OUT), banner + chunks.join('\n'));
console.log('生成 %s  (%d KB)  来源: %s', OUT,
  Math.round(fs.statSync(path.join(PUB, OUT)).size / 1024), PARTS.join(' + '));

if (!APPLY) {
  console.log('\n[DRY-RUN] 加 --apply 才会替换页面里的引用');
  process.exit(0);
}

// ── 替换页面引用 ────────────────────────────────────────────────────
const RE = {
  sitemap: /<script[^>]*\ssrc="(?:[^"]*\/)?sitemap\.js"[^>]*>\s*(?:<\/script>)?\n?/g,
  console_top: /<script[^>]*\ssrc="(?:[^"]*\/)?console_top\.js"[^>]*>\s*(?:<\/script>)?\n?/g,
  domainnav: /<script[^>]*\ssrc="(?:[^"]*\/)?domainnav\.js"[^>]*>\s*(?:<\/script>)?\n?/g
};

const tag = `<script src="/${OUT}"></script>\n`;
let changed = 0, skipped = 0;

fs.readdirSync(PUB).filter(f => f.endsWith('.html') && !f.includes('备份') && f !== OUT).sort().forEach(f => {
  const p = path.join(PUB, f);
  let src = fs.readFileSync(p, 'utf8');

  const hits = PARTS.map(k => (src.match(RE[k]) || []).length);
  if (!hits[0] && !hits[1] && !hits[2]) { skipped++; return; }

  // 记录三者最早出现的位置，合并包插在那里（保证在 consent.js 等后续脚本之前）
  let first = -1;
  ['sitemap', 'console_top', 'domainnav'].forEach(k => {
    const m = RE[k].exec(src);
    if (m && (first < 0 || m.index < first)) first = m.index;
    RE[k].lastIndex = 0;
  });

  // 先整体插入占位，再删三个旧引用（避免删除后位置错乱）
  src = src.slice(0, first) + tag + src.slice(first);
  ['sitemap', 'console_top', 'domainnav'].forEach(k => { src = src.replace(RE[k], ''); });

  const bak = path.join(PUB, f.replace('.html', '_改前备份_20261021.html'));
  if (!fs.existsSync(bak)) fs.copyFileSync(p, bak);
  fs.writeFileSync(p, src);
  changed++;
});

console.log('[APPLY] 页面引用合并：%d 页（%d 页未引三件套，跳过）', changed, skipped);

// 自检：合并后的文件真的能在 Node 里跑出 AppLinkSite 吗
const w = { location: { pathname: '/console.html', search: '', hash: '' } };
try {
  new Function('window', 'console', fs.readFileSync(path.join(PUB, OUT), 'utf8'))(w, console);
  console.log('自检：window.AppLinkSite = %s，DOMAINS %d 个',
    w.AppLinkSite ? '✓ 已挂载' : '✗ 缺失',
    w.AppLinkSite ? w.AppLinkSite.DOMAINS.length : 0);
} catch (e) {
  console.log('自检失败：' + e.message);
}
process.exit(0);
