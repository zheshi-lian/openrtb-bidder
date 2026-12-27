/* 生成 /guide/tarot/ 塔罗牌义页与牌阵页。
 * v1（2026-11-28 内容供给引擎 D1-D3）：22 张大阿卡纳「基础版」牌义页 + 系列索引页。
 *   为什么做：11-27 复盘钉死「内容更新 → GPTBot 当日回访」管道是活的（当日抓取实测），
 *   11-15 后来访归零的根因是公开内容停止更新。22 张牌义页 = 结构化可引用内容一次喂 22 个
 *   新 URL——AI 引擎答「XX 牌正位/逆位什么意思」最常引用的页面形态（FAQPage JSON-LD）。
 * v2（2026-12-20 塔罗做深）：有深度数据的牌走「深度版」模板（速览关键词 / 牌面象征 / 正逆位详解 /
 *   五个领域正逆位 / 牌阵位置 / 牌际组合 / 常见误读 / 自问清单 / 常见问题），约 2,500–3,000 字；
 *   新增牌阵页（scripts/tarot/spreads/）；索引页补「愚人之旅」与牌阵入口。
 *   没有深度数据的牌仍按 v1 模板输出，字节与此前已提交的页面一致（不会因为重跑而改动）。
 * v3（2026-12-27 免费产品合并后打通）：抽牌入口统一指「每日运势」/daily-fortune.html——旧 /tool/tarot.html 已 301
 *   （且跳转会丢 utm），按钮不再走它。文案按合并后的真实玩法写：选星座 → 当天固定抽出三牌阵（过去 / 现在 / 建议，
 *   78 张全牌库、含正逆位）→ 翻开的牌可点进牌义详解；没有「输入问题让 AI 解读塔罗」这一步，别把旧文案写回去。
 * 牌义口径：标准韦特塔罗公共牌义，大牌的牌名与 scripts/tarot/deck.json（每日运势的牌库，经 sync_tarot_deck.js 进引擎）同名对齐。
 * 运行：node scripts/build_tarot_guides             写出全部页面
 *       node scripts/build_tarot_guides --check     只比对不写；有页面与数据不一致时退出码 1
 *       TAROT_OUT_DIR=<空目录> node scripts/build_tarot_guides   输出到别处（不含其他会话的未提交行）
 * 内容源：scripts/tarot/cards/<slug>.json（深度牌义）、scripts/tarot/spreads/<slug>.json（牌阵）；
 *   质检：node scripts/check_tarot_content.js
 * 页面尾部约定（与已提交页面一致）：canonical 用 www（源站 apex→www 301）；nav/footer/track/house-ad/tool-cta
 *   带内容哈希版本串（规则同 scripts/ui_version.js）；tool-cta.js 挂在标题下的 p.sub 之后，模板别动这个结构。
 * 不碰别人的在制品：已有页面里其他会话未提交的 /ads.js 引用行（及文件尾换行），重写时原样保留；
 *   提交时用 TAROT_OUT_DIR 另出一份干净副本入库。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PUB = path.join(__dirname, '..', 'public');
const OUT = process.env.TAROT_OUT_DIR ? path.resolve(process.env.TAROT_OUT_DIR) : path.join(PUB, 'guide', 'tarot');
const DATA = path.join(__dirname, 'tarot');
const SITE = 'https://dellai.xyz';        // v1 页面面包屑里的地址（保持已提交页面字节不变）
const WWW = 'https://www.dellai.xyz';     // canonical / 分享地址
const CHECK = process.argv.includes('--check');

// 静态资源版本串：内容哈希前 10 位（带 ?v= 才命中长缓存，否则每次访问穿隧道校验）
const ver = (f) => crypto.createHash('md5').update(fs.readFileSync(path.join(PUB, f))).digest('hex').slice(0, 10);
const NAVV = ver('nav.js');

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* 抽牌入口（v3）：全部指向合并后的「每日运势」。utm 沿用站内内容页 → 产品页的既有口径（guide / tarot_<页面> / tarot_series），
 * 后台能把「从牌义页进来」和其它入口分开看。 */
const FORTUNE_URL = (medium) => `/daily-fortune.html?utm_source=guide&utm_medium=${medium}&utm_campaign=tarot_series`;
const TRY_TEXT = '牌义是公共知识，放进当天的牌局里才看得出它的意思。「每日运势」免费免注册：选好星座，当天固定抽出一组三牌阵（过去 / 现在 / 建议，78 张全牌库、含正逆位），翻开的牌可以直接点回这里看详解；隔天自动换一组。';

/* 22 张大阿卡纳：韦特标准牌义。up/re = 正逆位短句（与 tarot.html ARCANA 同源对齐）；
 * body = 详解扩写；三场景 = 可摘录的单句结论；advice = 今日可执行建议。 */
const CARDS = require('./tarot/base');

function faqLd(faqs) {
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map(f => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a },
    })),
  });
}

function page(c, prev, next) {
  const faqs = [
    { q: `${c.name}正位代表什么？`, a: `${c.name}正位的核心牌义是「${c.up}」。${c.upBody.slice(0, 90)}……` },
    { q: `${c.name}逆位是什么意思？`, a: `${c.name}逆位对应「${c.re}」。${c.reBody.slice(0, 90)}……` },
    { q: `今天抽到${c.name}怎么办？`, a: c.advice },
    { q: `${c.name}在事业 / 感情 / 财富上分别怎么说？`, a: `${c.career} ${c.love} ${c.wealth}` },
  ];
  const faqHtml = faqs.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n  ');
  const navHtml = [
    prev ? `<a class="pn" href="/guide/tarot/${prev.slug}.html">← ${esc(prev.name)}</a>` : '<span class="pn"></span>',
    `<a class="pn mid" href="/guide/ai-tarot.html">🔮 系列总览</a>`,
    next ? `<a class="pn" href="/guide/tarot/${next.slug}.html">${esc(next.name)} →</a>` : '<span class="pn"></span>',
  ].join('\n  ');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(c.name)}塔罗牌义详解：正位与逆位（含事业感情财富指引）</title>
<meta name="description" content="${esc(c.name)}（${c.sym}，大阿卡纳第 ${c.num} 号）正位牌义「${c.up}」，逆位「${c.re}」。含事业/感情/财富三场景解读、今日建议与常见问题。可在「每日运势」里抽今日三牌阵对照牌义。">
<link rel="canonical" href="${WWW}/guide/tarot/${c.slug}.html">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(c.name)}塔罗牌义详解：正位与逆位">
<meta property="og:description" content="${esc(c.name)}正位「${c.up}」，逆位「${c.re}」。含三场景解读与今日建议。">
<meta property="og:url" content="${WWW}/guide/tarot/${c.slug}.html">
<style>
  :root{--bg:#0b1020;--card:#15171f;--fg:#eceef2;--mut:#9aa0ad;--acc:#8b5cf6;--line:#2a2e3a}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1000px 500px at 70% -10%,#1e2129 0%,var(--bg) 55%);color:var(--fg);font:15px/1.85 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:780px;margin:0 auto;padding:56px 20px 90px}
  h1{font-size:30px;margin:0 0 10px;background:linear-gradient(to right,#fff,var(--acc));-webkit-background-clip:text;-webkit-text-fill-color:transparent}
  .sub{color:var(--mut);margin:0 0 26px;font-size:14px}
  h2{font-size:19px;margin:34px 0 12px}
  p{margin:0 0 14px}
  .def{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--acc);border-radius:12px;padding:16px 18px;margin:0 0 8px;color:#d7dbe6}
  .scenes{display:grid;grid-template-columns:1fr;gap:10px;margin-top:6px}
  @media(min-width:620px){.scenes{grid-template-columns:repeat(3,1fr)}}
  .scene{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
  .scene b{display:block;margin-bottom:6px;color:var(--acc)}
  .scene span{font-size:13.5px;color:#c9cede}
  details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:10px}
  summary{cursor:pointer;font-weight:700;font-size:14.5px}
  details p{color:var(--mut);margin:10px 0 2px;font-size:14px}
  .advice{background:linear-gradient(160deg,rgba(139,92,246,.12),rgba(168,85,247,.06));border:1px solid rgba(139,92,246,.4);border-radius:12px;padding:16px 18px;margin:18px 0}
  .advice b{color:var(--acc)}
  .cta{display:inline-block;margin-top:6px;padding:11px 22px;border-radius:9px;background:linear-gradient(92deg,#8b5cf6,#a855f7);color:#fff;font-weight:700;text-decoration:none}
  .fine{margin-top:26px;font-size:12.5px;color:var(--mut);border-top:1px solid var(--line);padding-top:14px}
  .crumb{font-size:12px;color:var(--mut);margin-bottom:18px}
  .crumb a{color:var(--mut);text-decoration:none}
  .pnrow{display:flex;justify-content:space-between;gap:10px;margin-top:34px}
  .pn{display:inline-block;padding:10px 14px;border:1px solid var(--line);border-radius:10px;color:var(--fg);text-decoration:none;font-size:13.5px}
  .pn:hover{border-color:var(--acc)}
  .pn.mid{color:var(--acc);border-color:rgba(139,92,246,.4)}
</style>
<script type="application/ld+json">${faqLd(faqs)}</script>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
{"@type":"ListItem","position":1,"name":"免费产品","item":"${SITE}/free-tools.html"},
{"@type":"ListItem","position":2,"name":"AI 塔罗指南","item":"${SITE}/guide/ai-tarot.html"},
{"@type":"ListItem","position":3,"name":"${esc(c.name)}牌义"}]}
</script>
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <div class="crumb"><a href="/free-tools.html">免费产品</a> › <a href="/guide/ai-tarot.html">AI 塔罗指南</a> › ${esc(c.name)}牌义</div>
  <h1>${esc(c.name)}${c.sym}：正位与逆位牌义详解</h1>
  <p class="sub">大阿卡纳第 ${c.num} 号 · 塔罗 22 张系列 · 附事业 / 感情 / 财富指引</p>

  <div class="def"><b>${esc(c.name)}正位：${esc(c.up)}。</b>${esc(c.upBody)}</div>

  <h2>逆位：${esc(c.re)}</h2>
  <p>${esc(c.reBody)}</p>

  <h2>三个场景速读</h2>
  <div class="scenes">
    <div class="scene"><b>事业</b><span>${esc(c.career)}</span></div>
    <div class="scene"><b>感情</b><span>${esc(c.love)}</span></div>
    <div class="scene"><b>财富</b><span>${esc(c.wealth)}</span></div>
  </div>

  <div class="advice"><b>今日建议：</b>${esc(c.advice)}</div>

  <h2>常见问题</h2>
  ${faqHtml}

  <h2>亲手抽一次试试</h2>
  <p>${esc(TRY_TEXT)}</p>
  <p><a class="cta" href="${FORTUNE_URL('tarot_' + c.slug)}"> 抽今日三牌阵（免注册） →</a></p>

  <div class="pnrow">
  ${navHtml}
  </div>

  <p class="fine">牌义口径：标准韦特塔罗大阿卡纳公共牌义体系；页面由 AppLink 塔罗牌义库生成，牌名与「每日运势」的 78 张牌库一一对应。塔罗解读仅供娱乐与自我觉察，不构成任何决策建议。</p>
  <div data-house-ad="1"></div>
</div>
${tailScripts({ house: true, cta: true })}
</body>
</html>`;
}

/* 页尾公共脚本（已提交页面里的写法：house-ad 那行前有两个空格的缩进，照抄保持字节一致）。
 * sitemap.js 必须排在 nav.js 前面：nav.js 靠它挂上 window.AppLinkSite，缺了就直接返回、顶栏一条都不渲染
 * （2026-12-20 之前全部牌义页都缺这一行，顶栏一直是一条 56px 的空白带）。 */
function tailScripts(o) {
  return `<script defer src="/sitemap.js?v=${ver('sitemap.js')}"></script>
<script defer src="/nav.js?v=${ver('nav.js')}"></script>
<script src="/footer.js?v=${ver('footer.js')}"></script>
<script src="/track.js?v=${ver('track.js')}" data-app="guide" defer></script>${o.house ? `
  <script src="/house-ad.js?v=${ver('house-ad.js')}" defer></script>` : ''}${o.cta ? `
<script src="/tool-cta.js?v=${ver('tool-cta.js')}" defer></script>` : ''}`;
}

/* ── v2 深度版牌义页 ─────────────────────────────────────────────
 * 内容来自 scripts/tarot/cards/<slug>.json；牌名、正逆位短句、今日建议沿用 CARDS（与抽牌工具同源）。
 * 全部正文写在源码里（不靠脚本后渲染），每张牌的每一节都是这张牌独有的内容。 */
const ROMAN = ['0', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX', 'XXI'];
const DOMAINS = [['love', '爱情'], ['career', '事业与学业'], ['money', '财运'], ['health', '健康'], ['spirit', '心灵与成长']];
const POSITION_NAMES = { past: '过去位', present: '现在位', future: '未来位', obstacle: '阻碍位', advice: '建议位', outcome: '结果位' };

const ld = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
const breadcrumbLd = (items) => ld({
  '@context': 'https://schema.org', '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, url], i) => ({ '@type': 'ListItem', position: i + 1, name, item: url })),
});
const faqLdOf = (faqs) => ld({
  '@context': 'https://schema.org', '@type': 'FAQPage',
  mainEntity: faqs.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
});

const DEEP_CSS = `
  :root{--bg:#0b1020;--card:#15171f;--fg:#eceef2;--mut:#9aa0ad;--acc:#8b5cf6;--up:#34d399;--re:#f0a5c0;--line:#2a2e3a}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1000px 500px at 70% -10%,#1e2129 0%,var(--bg) 55%);color:var(--fg);font:15px/1.85 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:820px;margin:0 auto;padding:48px 20px 90px}
  h1{font-size:30px;margin:0 0 10px;background:linear-gradient(to right,#fff,var(--acc));-webkit-background-clip:text;-webkit-text-fill-color:transparent}
  .sub{color:var(--mut);margin:0 0 22px;font-size:14px}
  h2{font-size:21px;margin:38px 0 12px;padding-top:6px;scroll-margin-top:76px}
  h3{font-size:16px;margin:18px 0 6px;color:#d7dbe6}
  p{margin:0 0 14px}
  a{color:#c4b5fd}
  .crumb{font-size:12px;color:var(--mut);margin-bottom:18px}
  .crumb a{color:var(--mut);text-decoration:none}
  .quick{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:0 0 12px}
  .krow{display:flex;gap:10px;align-items:flex-start;margin:0 0 10px;font-size:14px}
  .krow b{flex:none;width:84px;color:var(--mut);font-weight:600;padding-top:3px}
  .kws{display:flex;flex-wrap:wrap;gap:6px}
  .kw{display:inline-block;padding:2px 11px;border-radius:999px;font-size:13px;border:1px solid var(--line)}
  .kw.up{color:var(--up);border-color:rgba(52,211,153,.35);background:rgba(52,211,153,.07)}
  .kw.re{color:var(--re);border-color:rgba(240,165,192,.35);background:rgba(240,165,192,.07)}
  dl.facts{display:grid;grid-template-columns:repeat(2,1fr);gap:10px 14px;margin:0;padding-top:14px;border-top:1px solid var(--line)}
  @media(min-width:620px){dl.facts{grid-template-columns:repeat(4,1fr)}}
  dl.facts dt{color:var(--mut);font-size:12.5px}
  dl.facts dd{margin:0;color:#e3e6ee;font-weight:600;font-size:14.5px}
  .toc{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:12px 18px;margin:0 0 10px;font-size:13.5px}
  .toc>b{color:var(--mut);font-weight:600}
  .toc ol{margin:6px 0 0;padding-left:20px;columns:2;column-gap:28px}
  @media(max-width:619px){.toc ol{columns:1}}
  .toc li{margin-bottom:3px;break-inside:avoid}
  .toc a{color:#c9cede;text-decoration:none}
  .toc a:hover{color:var(--acc)}
  table.dom{width:100%;border-collapse:collapse;font-size:14px;margin:6px 0 0}
  table.dom th,table.dom td{border:1px solid var(--line);padding:10px 12px;text-align:left;vertical-align:top}
  table.dom thead th{background:#1b1e28;color:var(--acc)}
  table.dom tbody th{white-space:nowrap;color:#e3e6ee;font-weight:700}
  .lab{display:none}
  @media(max-width:619px){
    table.dom,table.dom tbody,table.dom tr,table.dom th,table.dom td{display:block;border:0}
    table.dom thead{display:none}
    table.dom tr{border:1px solid var(--line);border-radius:10px;padding:12px 14px;margin-bottom:10px;background:var(--card)}
    table.dom tbody th{margin-bottom:6px}
    table.dom td{padding:3px 0}
    .lab{display:inline-block;min-width:3.5em;margin-right:8px;font-size:12px;font-weight:700;color:var(--mut)}
    .lab.up{color:var(--up)}
    .lab.re{color:var(--re)}
  }
  ul.pos{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:1fr;gap:10px}
  @media(min-width:620px){ul.pos{grid-template-columns:1fr 1fr}}
  ul.pos li{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 14px;font-size:14px;color:#c9cede}
  ul.pos b{display:block;color:var(--acc);margin-bottom:4px}
  .more{font-size:13.5px;color:var(--mut)}
  ul.combo{margin:0;padding:0;list-style:none}
  ul.combo li{padding:10px 0;border-bottom:1px solid var(--line);font-size:14.5px}
  ul.combo .pair{display:block;font-weight:700;text-decoration:none;margin-bottom:2px}
  .tag{display:inline-block;margin-right:8px;padding:0 8px;border-radius:999px;font-size:11.5px;line-height:1.7;vertical-align:1px}
  .tag.no{color:var(--re);border:1px solid rgba(240,165,192,.4)}
  .tag.ok{color:var(--up);border:1px solid rgba(52,211,153,.4)}
  dl.myth{margin:0}
  dl.myth div{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:10px}
  dl.myth dt{font-weight:700;font-size:14.5px}
  dl.myth dd{margin:6px 0 0;font-size:14px;color:#c9cede}
  ol.qs{margin:0 0 4px;padding-left:22px}
  ol.qs li{margin-bottom:8px}
  .advice{background:linear-gradient(160deg,rgba(139,92,246,.12),rgba(168,85,247,.06));border:1px solid rgba(139,92,246,.4);border-radius:12px;padding:16px 18px;margin:18px 0}
  .advice b{color:var(--acc)}
  .try{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:18px 0}
  .try p{color:#c9cede;margin-bottom:10px}
  .cta{display:inline-block;margin-top:6px;padding:11px 22px;border-radius:9px;background:linear-gradient(92deg,#8b5cf6,#a855f7);color:#fff;font-weight:700;text-decoration:none}
  details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:10px}
  summary{cursor:pointer;font-weight:700;font-size:14.5px}
  details p{color:var(--mut);margin:10px 0 2px;font-size:14px}
  .fine{margin-top:26px;font-size:12.5px;color:var(--mut);border-top:1px solid var(--line);padding-top:14px}
  .pnrow{display:flex;justify-content:space-between;gap:10px;margin-top:34px;flex-wrap:wrap}
  .pn{display:inline-block;padding:10px 14px;border:1px solid var(--line);border-radius:10px;color:var(--fg);text-decoration:none;font-size:13.5px}
  .pn:hover{border-color:var(--acc)}
  .pn.mid{color:var(--acc);border-color:rgba(139,92,246,.4)}
`;

function deepPage(c, d, byName) {
  const name = c.name, url = `${WWW}/guide/tarot/${c.slug}.html`;
  const title = `${name}塔罗牌义：正位、逆位含义与爱情事业财运解读`;
  const chips = (arr, cls) => arr.map(k => `<span class="kw ${cls}">${esc(k)}</span>`).join('');
  const isMajor = d.arcana !== 'minor';
  const facts = isMajor
    ? [['牌面编号', `大阿卡纳 ${c.num} 号（${ROMAN[c.num]}）`], ['所属', '韦特塔罗 · 大阿卡纳'], ['对应元素', d.element], ['常见占星对应', d.astro]]
    : [['牌面编号', `${d.suit} ${c.num}`], ['所属', `韦特塔罗 · 小阿卡纳`], ['对应元素', d.element], ['数字含义', d.astro]];
  const factHtml = facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
  const toc = [
    ['meaning', `一句话读懂${name}`], ['imagery', '牌面与象征'], ['upright', `${name}正位的含义`], ['reversed', `${name}逆位的含义`],
    ['domains', '五个领域的正位与逆位'], ['positions', '落在牌阵的不同位置'], ['combos', '与其他牌同时出现'],
    ['myths', '常见误读'], ['ask', '可以问自己的问题'], ['faq', '常见问题'],
  ].map(([id, t], i) => `<li><a href="#${id}">${esc(t)}</a></li>`).join('');
  // 表格单元格自带列名（.lab）：桌面端表头已可见故隐藏，窄屏表格折成卡片时显示。列名是真实文本，不靠 CSS 生成
  const domainRows = DOMAINS.map(([k, label]) =>
    `      <tr><th scope="row">${label}</th><td><span class="lab up">正位</span>${esc(d.domains[k].up)}</td><td><span class="lab re">逆位</span>${esc(d.domains[k].re)}</td></tr>`).join('\n');
  const posItems = Object.keys(POSITION_NAMES).filter(k => d.positions[k]).map(k =>
    `<li><b>${POSITION_NAMES[k]}</b>${esc(d.positions[k])}</li>`).join('\n    ');
  const comboItems = d.combos.filter(x => byName[x.with]).map(x =>
    `<li><a class="pair" href="/guide/tarot/${byName[x.with].slug}.html">${esc(name)} + ${esc(x.with)}</a>${esc(x.text)}</li>`).join('\n    ');
  // 「误读 / 实际上」必须是正文里的真实文本，不能只靠 CSS 画出来：只读源码的引擎会把错误说法当成我们的观点摘走
  const mythItems = d.myths.map(m =>
    `<div><dt><span class="tag no">误读</span>${esc(m.myth)}</dt><dd><span class="tag ok">实际上</span>${esc(m.fact)}</dd></div>`).join('\n  ');
  const qItems = d.questions.map(q => `<li>${esc(q)}</li>`).join('');
  const faqHtml = d.faq.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n  ');
  const article = {
    '@context': 'https://schema.org', '@type': 'Article', headline: title, description: d.description, inLanguage: 'zh-CN',
    author: { '@type': 'Organization', name: 'AppLink', url: `${WWW}/` },
    publisher: { '@type': 'Organization', name: 'AppLink' },
    datePublished: d.updated, dateModified: d.updated,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    articleSection: '塔罗牌义', keywords: [...d.keywordsUp, ...d.keywordsRe].join('、'),
    about: { '@type': 'Thing', name: `${name}（${d.en}）`, description: d.summary },
    isPartOf: { '@type': 'CollectionPage', name: '塔罗牌义大全', url: `${WWW}/guide/tarot/index.html` },
  };
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(d.description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(d.description)}">
<meta property="og:url" content="${url}">
<style>${DEEP_CSS}</style>
${ld(article)}
${faqLdOf(d.faq)}
${breadcrumbLd([['免费产品', `${WWW}/free-tools.html`], ['AI 塔罗指南', `${WWW}/guide/ai-tarot.html`], ['塔罗牌义大全', `${WWW}/guide/tarot/index.html`], [name, url]])}
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <nav class="crumb" aria-label="面包屑"><a href="/free-tools.html">免费产品</a> › <a href="/guide/ai-tarot.html">AI 塔罗指南</a> › <a href="/guide/tarot/index.html">塔罗牌义大全</a> › ${esc(name)}</nav>
  <h1>${esc(name)}塔罗牌义详解</h1>
  <p class="sub">${esc(d.en)} · ${isMajor ? `大阿卡纳第 ${c.num} 号` : `${esc(d.suit)} ${c.num}`} · 正位 / 逆位 · 爱情、事业、财运、健康与心灵 · 牌阵位置 · 牌际组合</p>

  <div class="quick">
    <div class="krow"><b>正位关键词</b><span class="kws">${chips(d.keywordsUp, 'up')}</span></div>
    <div class="krow"><b>逆位关键词</b><span class="kws">${chips(d.keywordsRe, 're')}</span></div>
    <dl class="facts">${factHtml}</dl>
  </div>

  <nav class="toc" aria-label="本文目录"><b>本文包含</b>
    <ol>${toc}</ol>
  </nav>

  <h2 id="meaning">一句话读懂${esc(name)}</h2>
  <p>${esc(d.summary)}</p>

  <h2 id="imagery">牌面与象征</h2>
  ${d.imagery.map(p => `<p>${esc(p)}</p>`).join('\n  ')}

  <h2 id="upright">${esc(name)}正位的含义</h2>
  ${d.upright.map(p => `<p>${esc(p)}</p>`).join('\n  ')}

  <h2 id="reversed">${esc(name)}逆位的含义</h2>
  ${d.reversed.map(p => `<p>${esc(p)}</p>`).join('\n  ')}

  <h2 id="domains">爱情、事业、财运、健康与心灵：${esc(name)}的正位与逆位</h2>
  <table class="dom">
    <thead><tr><th scope="col">领域</th><th scope="col">正位</th><th scope="col">逆位</th></tr></thead>
    <tbody>
${domainRows}
    </tbody>
  </table>

  <h2 id="positions">${esc(name)}落在牌阵的不同位置</h2>
  <p>同一张牌，放在牌阵的不同位置，说法不一样。以三牌阵和常见六牌位的读法为例：</p>
  <ul class="pos">
    ${posItems}
  </ul>
  <p class="more">三个位置怎么连起来读：见《<a href="/guide/tarot/spreads/three-card.html">三牌阵怎么读：过去、现在、未来</a>》。</p>

  <h2 id="combos">${esc(name)}与其他牌同时出现</h2>
  <p>牌不会单独出现。${esc(name)}和下面这些牌在一起时，读法会明显不同（点牌名可看那张牌的详解）：</p>
  <ul class="combo">
    ${comboItems}
  </ul>

  <h2 id="myths">关于${esc(name)}的常见误读</h2>
  <dl class="myth">
  ${mythItems}
  </dl>

  <h2 id="ask">抽到${esc(name)}，可以问自己这几个问题</h2>
  <ol class="qs">
    ${qItems}
  </ol>
  <div class="advice"><b>今日建议：</b>${esc(c.advice)}</div>
  <div class="try">
    <p>${esc(TRY_TEXT)}</p>
    <a class="cta" href="${FORTUNE_URL('tarot_' + c.slug)}"> 抽今日三牌阵（免注册） →</a>
  </div>

  <h2 id="faq">常见问题</h2>
  ${faqHtml}

  <div class="pnrow">
    <a class="pn" href="/guide/tarot/${c.prevSlug}.html">← ${esc(c.prevName)}</a>
    <a class="pn mid" href="/guide/tarot/index.html">📜 塔罗牌义大全</a>
    <a class="pn" href="/guide/tarot/${c.nextSlug}.html">${esc(c.nextName)} →</a>
  </div>

  <p class="fine">牌义口径：标准韦特塔罗公共牌义体系；牌名与「每日运势」的 78 张牌库同名对齐。本文为原创编写，更新于 ${esc(d.updated)}。塔罗解读仅供娱乐与自我觉察，不构成任何决策建议。</p>
  <div data-house-ad="1"></div>
</div>
${tailScripts({ house: true, cta: true })}
</body>
</html>`;
}

/* ── v2 牌阵页：/guide/tarot/spreads/<slug>.html ───────────────── */
function spreadPage(s, byName) {
  const url = `${WWW}/guide/tarot/spreads/${s.slug}.html`;
  const title = `${s.name}怎么读：${s.tagline}`;
  const cardLink = (n) => byName[n] ? `<a href="/guide/tarot/${byName[n].slug}.html">${esc(n)}</a>` : esc(n);
  const toc = [
    ['what', `${s.name}是什么`], ['positions', '每个位置回答什么问题'], ['steps', '怎么抽、怎么读'], ['story', '把牌连成一个故事'],
    ['example', '示例解读'], ['variations', '常见变化'], ['misuses', '常见误用'], ['faq', '常见问题'],
  ].map(([id, t]) => `<li><a href="#${id}">${esc(t)}</a></li>`).join('');
  const posHtml = s.positions.map((p, i) => `<li><b>${i + 1}. ${esc(p.name)}</b><span class="asks">${esc(p.asks)}</span>${esc(p.meaning)}</li>`).join('\n    ');
  const stepHtml = s.steps.map(t => `<li>${esc(t)}</li>`).join('\n    ');
  const storyHtml = s.story.map(b => `<h3>${esc(b.title)}</h3>\n  <p>${esc(b.text)}</p>`).join('\n  ');
  const exCards = s.example.cards.map(x =>
    `<tr><th scope="row">${esc(x.pos)}</th><td><span class="lab">牌</span>${cardLink(x.card)}${x.reversed ? '（逆位）' : '（正位）'}</td><td><span class="lab">怎么读</span>${esc(x.reading)}</td></tr>`).join('\n');
  const varRows = s.variations.map(v =>
    `<tr><th scope="row">${esc(v.name)}</th><td><span class="lab">三个位置</span>${esc(v.positions)}</td><td><span class="lab">适合问</span>${esc(v.goodFor)}</td></tr>`).join('\n');
  const misuseHtml = s.misuses.map(m =>
    `<div><dt><span class="tag no">误用</span>${esc(m.myth)}</dt><dd><span class="tag ok">实际上</span>${esc(m.fact)}</dd></div>`).join('\n  ');
  const faqHtml = s.faq.map(f => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n  ');
  const article = {
    '@context': 'https://schema.org', '@type': 'Article', headline: title, description: s.description, inLanguage: 'zh-CN',
    author: { '@type': 'Organization', name: 'AppLink', url: `${WWW}/` },
    publisher: { '@type': 'Organization', name: 'AppLink' },
    datePublished: s.updated, dateModified: s.updated,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    articleSection: '塔罗牌阵', keywords: `${s.name}、${s.tagline}`.replace(/ · /g, '、'),
    about: { '@type': 'Thing', name: `${s.name}（${s.en}）`, description: s.summary[0] },
    isPartOf: { '@type': 'CollectionPage', name: '塔罗牌义大全', url: `${WWW}/guide/tarot/index.html` },
  };
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(s.description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(s.description)}">
<meta property="og:url" content="${url}">
<style>${DEEP_CSS}
  ul.pos li .asks{display:block;color:#e3e6ee;font-weight:600;margin-bottom:4px}
  .exq{background:linear-gradient(160deg,rgba(139,92,246,.12),rgba(168,85,247,.06));border:1px solid rgba(139,92,246,.4);border-radius:12px;padding:14px 18px;margin:0 0 14px;color:#e3e6ee}
  .exq b{color:var(--acc)}
</style>
${ld(article)}
${faqLdOf(s.faq)}
${breadcrumbLd([['免费产品', `${WWW}/free-tools.html`], ['AI 塔罗指南', `${WWW}/guide/ai-tarot.html`], ['塔罗牌义大全', `${WWW}/guide/tarot/index.html`], [s.name, url]])}
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <nav class="crumb" aria-label="面包屑"><a href="/free-tools.html">免费产品</a> › <a href="/guide/ai-tarot.html">AI 塔罗指南</a> › <a href="/guide/tarot/index.html">塔罗牌义大全</a> › ${esc(s.name)}</nav>
  <h1>${esc(title)}</h1>
  <p class="sub">入门牌阵 · ${esc(s.en)} · 位置含义 / 抽牌步骤 / 连读方法 / 示例解读 / 常见变化</p>

  <div class="quick">
    <dl class="facts" style="border-top:0;padding-top:0;grid-template-columns:1fr">
      ${s.facts.map(f => `<div><dt>${esc(f.k)}</dt><dd style="font-weight:500">${esc(f.v)}</dd></div>`).join('\n      ')}
    </dl>
  </div>

  <nav class="toc" aria-label="本文目录"><b>本文包含</b>
    <ol>${toc}</ol>
  </nav>

  <h2 id="what">${esc(s.name)}是什么</h2>
  ${s.summary.map(p => `<p>${esc(p)}</p>`).join('\n  ')}

  <h2 id="positions">每个位置回答什么问题</h2>
  <ul class="pos">
    ${posHtml}
  </ul>

  <h2 id="steps">怎么抽、怎么读：五个步骤</h2>
  <ol class="qs" style="font-size:14.5px">
    ${stepHtml}
  </ol>

  <h2 id="story">把牌连成一个故事</h2>
  <p>新手最容易犯的错，是把牌阵当成三个独立的问题、逐张查牌义。牌阵的意思在牌与牌之间的关系里。下面五个角度，从整体看到细节：</p>
  ${storyHtml}

  <h2 id="example">示例解读</h2>
  <p class="exq"><b>问题：</b>${esc(s.example.question)}</p>
  <table class="dom ex">
    <thead><tr><th scope="col">位置</th><th scope="col">牌</th><th scope="col">在这个位置怎么读</th></tr></thead>
    <tbody>
${exCards}
    </tbody>
  </table>
  <h3 style="margin-top:18px">连起来是什么故事</h3>
  <p>${esc(s.example.story)}</p>
  <h3>可以带走的建议</h3>
  <p>${esc(s.example.advice)}</p>

  <h2 id="variations">${esc(s.name)}的几种常见变化</h2>
  <p>同样是三张牌，换一下三个位置的名字，就能回答另一类问题。下面几种变化最常用：</p>
  <table class="dom">
    <thead><tr><th scope="col">牌阵</th><th scope="col">三个位置</th><th scope="col">适合问什么</th></tr></thead>
    <tbody>
${varRows}
    </tbody>
  </table>

  <h2 id="misuses">常见误用</h2>
  <dl class="myth">
  ${misuseHtml}
  </dl>

  <h2 id="faq">常见问题</h2>
  ${faqHtml}

  <div class="try">
    <p>「每日运势」里已经内置三牌阵，免费免注册：选好星座，当天固定抽出「过去 / 现在 / 建议」三张（78 张全牌库、含正逆位）。前两个位置的读法与本页完全相同；第三张把「未来」换成「建议」——不预测会怎样，只给今天就能做的一步。想按本页的「过去 / 现在 / 未来」来练，把第三张当未来位读即可。</p>
    <a class="cta" href="${FORTUNE_URL('tarot_spread_' + s.slug)}"> 抽今日三牌阵（免注册） →</a>
  </div>

  <div class="pnrow">
    <a class="pn" href="/guide/tarot/index.html">← 塔罗牌义大全</a>
    <a class="pn mid" href="/guide/ai-tarot.html">🔮 AI 塔罗指南</a>
  </div>

  <p class="fine">牌义口径：标准韦特塔罗公共牌义体系。本文为原创编写，更新于 ${esc(s.updated)}。塔罗解读仅供娱乐与自我觉察，不构成任何决策建议。</p>
  <div data-house-ad="1"></div>
</div>
${tailScripts({ house: true, cta: true })}
</body>
</html>`;
}

/* 深度牌义 / 牌阵数据：一个文件一页（JSON，便于小批量增补与逐张评审） */
function readJsonDir(sub) {
  const dir = path.join(DATA, sub);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort()
    .map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
}

/* 其他会话未提交的 /ads.js 引用行，以及它带入的文件尾换行：重写时原样保留，不替对方提交 */
const FOREIGN_RE = /<script src="\/ads\.js[^"]*"[^>]*><\/script>/;
function keepForeign(oldHtml, newHtml) {
  let out = newHtml;
  const m = oldHtml && oldHtml.match(FOREIGN_RE);
  if (m && !out.includes(m[0])) out = out.replace(/\n<\/body>/, `\n${m[0]}\n</body>`);
  if (oldHtml && oldHtml.endsWith('\n') && !out.endsWith('\n')) out += '\n';
  return out;
}

function writePage(rel, html, stat) {
  const file = path.join(OUT, rel);
  // 比对前把已有页面的 CRLF 统一成 LF：autocrlf=true 的干净检出会给页面加 CR，不统一的话 --check 会把所有页面误报成 STALE
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
  const next = keepForeign(old, html);
  if (next === old) { stat.same++; return; }
  if (CHECK) { stat.stale.push(rel); return; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, next);
  stat.written.push(rel);
}

function main() {
  const stat = { written: [], same: 0, stale: [], deep: [] };
  const deep = readJsonDir('cards');
  const spreads = readJsonDir('spreads');
  const byName = Object.fromEntries(CARDS.map(c => [c.name, c]));

  // 先质检再写出：结构、篇幅、跨牌重复、内链目标，不达标不出半成品
  const problems = require('./check_tarot_content').check({ CARDS, deep, spreads });
  if (problems.length) {
    console.error(`content check failed (${problems.length}):`);
    problems.forEach(p => console.error('  - ' + p));
    process.exit(2);
  }

  const deepBySlug = Object.fromEntries(deep.map(d => [d.slug, d]));
  CARDS.forEach((c, i) => {
    const prev = CARDS[(i - 1 + CARDS.length) % CARDS.length];
    const next = CARDS[(i + 1) % CARDS.length];
    const d = deepBySlug[c.slug];
    if (d) stat.deep.push(c.slug);
    const cc = { ...c, prevSlug: prev.slug, prevName: prev.name, nextSlug: next.slug, nextName: next.name };
    writePage(c.slug + '.html', d ? deepPage(cc, d, byName) : page(c, prev, next), stat);
  });
  spreads.forEach(s => writePage(`spreads/${s.slug}.html`, spreadPage(s, byName), stat));

  // 系列索引页：/guide/tarot/index.html（22 张总览 + 各页内链，AI 爬虫的入口枢纽）。
  // 已做深的牌带「详解版」标记；导语按实际做深的数量措辞，全部做完后自动换成完整说法。
  const cells = CARDS.map(c =>
    `<a class="tc" href="/guide/tarot/${c.slug}.html"><span class="s">${c.sym}</span><b>${esc(c.name)}</b><span class="u">${esc(c.up)}</span>${deepBySlug[c.slug] ? '<span class="d">详解版</span>' : ''}</a>`).join('\n    ');
  const allDeep = stat.deep.length === CARDS.length;
  const lead = allDeep
    ? '点任意一张进入详解页——正位与逆位、五个领域的解读、牌阵位置、牌际组合与常见误读。'
    : `点任意一张进入牌义页。其中 ${stat.deep.length} 张（带「详解版」标记）已扩充为详解：五个领域的正逆位、牌阵位置、牌际组合与常见误读；其余为正逆位详解、事业感情财富速读与今日建议。`;
  // 愚人之旅：愚人是旅人，其余 21 张每七张一组
  const ACTS = [
    { from: 1, title: '第一组 · 1–7 号', range: '魔术师 → 战车', text: '对外部世界的探索。愚人出发，魔术师拿到工具，女祭司与皇后、皇帝分别是内在与外在的法则，教皇与恋人处理传承和选择，战车冲出去证明自己。' },
    { from: 8, title: '第二组 · 8–14 号', range: '力量 → 节制', text: '向内走。力量学会温柔，隐士独自找答案，命运之轮遇见无常，正义承担因果，倒吊人换一个视角，死神放手，节制把对立的两端调和起来。' },
    { from: 15, title: '第三组 · 15–21 号', range: '恶魔 → 世界', text: '面对更深的东西。恶魔照见欲望与束缚，高塔拆掉假的结构，星星在废墟上重建信心，月亮穿过不确定，太阳重新明亮，审判听见召唤，世界完成闭环——然后回到愚人，开始下一段。' },
  ];
  const actHtml = ACTS.map(a => {
    const first = CARDS.find(c => c.num === a.from);
    return `<div class="act"><b><a href="/guide/tarot/${first.slug}.html">${a.title}</a><br>${a.range}</b>${a.text}</div>`;
  }).join('\n    ');
  const spreadLinks = spreads.map(s =>
    `<a class="lk" href="/guide/tarot/spreads/${s.slug}.html"><b>☷ ${esc(s.name)}怎么读：${esc(s.tagline)}</b><span>每个位置回答什么问题、怎么抽怎么读、怎样把牌连成故事，附示例解读与常见变化</span></a>`).join('\n    ');
  const index = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>塔罗 22 张大牌牌义大全：正位逆位速查（大阿卡纳系列）</title>
<meta name="description" content="22 张大阿卡纳塔罗牌义速查：愚人到世界的正位、逆位核心含义与今日建议，逐张详解页导航。附愚人之旅与三牌阵读法；可在「每日运势」里抽今日三牌阵对照牌义。">
<link rel="canonical" href="${WWW}/guide/tarot/index.html">
${ld({ '@context': 'https://schema.org', '@type': 'CollectionPage', name: '塔罗 22 张大牌牌义大全', url: `${WWW}/guide/tarot/index.html`, inLanguage: 'zh-CN',
  isPartOf: { '@type': 'WebSite', name: 'AppLink', url: `${WWW}/` },
  mainEntity: { '@type': 'ItemList', numberOfItems: CARDS.length,
    itemListElement: CARDS.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: `${c.name}塔罗牌义`, url: `${WWW}/guide/tarot/${c.slug}.html` })) } })}
${breadcrumbLd([['免费产品', `${WWW}/free-tools.html`], ['AI 塔罗指南', `${WWW}/guide/ai-tarot.html`], ['塔罗牌义大全', `${WWW}/guide/tarot/index.html`]])}
<style>
  :root{--bg:#0b1020;--card:#15171f;--fg:#eceef2;--mut:#9aa0ad;--acc:#8b5cf6;--line:#2a2e3a}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1000px 500px at 70% -10%,#1e2129 0%,var(--bg) 55%);color:var(--fg);font:15px/1.85 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:860px;margin:0 auto;padding:56px 20px 90px}
  h1{font-size:30px;margin:0 0 10px;background:linear-gradient(to right,#fff,var(--acc));-webkit-background-clip:text;-webkit-text-fill-color:transparent}
  .sub{color:var(--mut);margin:0 0 26px;font-size:14px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
  .tc{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px;text-decoration:none;color:var(--fg);transition:.15s}
  .tc:hover{border-color:var(--acc);transform:translateY(-2px)}
  .tc .s{font-size:24px}
  .tc b{display:block;margin:6px 0 4px}
  .tc .u{font-size:12px;color:var(--mut)}
  .tc .d{display:inline-block;margin-top:6px;font-size:10.5px;line-height:1.6;color:#34d399;border:1px solid rgba(52,211,153,.4);border-radius:999px;padding:0 7px}
  .lead{color:#c9cede;margin:-8px 0 20px;font-size:14px}
  .sec2{font-size:19px;margin:34px 0 12px}
  .sec2+p{color:#c9cede;font-size:14px}
  .acts{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:0 0 6px}
  @media(max-width:619px){.acts{grid-template-columns:1fr}}
  .act{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;font-size:13.5px;color:#c9cede}
  .act b{display:block;margin-bottom:6px;color:var(--acc)}
  .act a{color:var(--acc);text-decoration:none}
  .links{display:grid;grid-template-columns:1fr 1fr;gap:10px}
  @media(max-width:619px){.links{grid-template-columns:1fr}}
  .lk{display:block;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;text-decoration:none;color:var(--fg);transition:.15s}
  .lk:hover{border-color:var(--acc);transform:translateY(-1px)}
  .lk b{display:block;margin-bottom:4px}
  .lk span{font-size:12.5px;color:var(--mut)}
  .cta{display:inline-block;margin-top:18px;padding:11px 22px;border-radius:9px;background:linear-gradient(92deg,#8b5cf6,#a855f7);color:#fff;font-weight:700;text-decoration:none}
</style>
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <div class="crumb" style="font-size:12px;color:var(--mut);margin-bottom:18px"><a style="color:var(--mut);text-decoration:none" href="/free-tools.html">免费产品</a> › <a style="color:var(--mut);text-decoration:none" href="/guide/ai-tarot.html">AI 塔罗指南</a> › 22 张牌义</div>
  <h1>塔罗 22 张大牌牌义大全</h1>
  <p class="sub">大阿卡纳愚人 → 世界 · 每张含正位 / 逆位详解与今日建议 · 点击任意牌进入详解页</p>
  <p class="lead">22 张大阿卡纳是塔罗牌里的「主线牌」，每一张对应一个人生层面的主题：出发、秩序、爱、转折、结束、圆满。按编号排列如下，${lead}</p>
  <div class="grid">
    ${cells}
  </div>

  <h2 class="sec2">从 0 号到 21 号：一段叫「愚人之旅」的旅程</h2>
  <p>把愚人当作旅人、其余 21 张按每七张分成三组，整副大牌就能读成一段完整的人生旅程。这是一种常见的读法，不是唯一读法——但它能帮你记住每张牌出现在「人生哪一段」。</p>
  <div class="acts">
    ${actHtml}
  </div>

  <h2 class="sec2">牌阵与读法</h2>
  <div class="links">
    ${spreadLinks}
    <a class="lk" href="/guide/ai-tarot.html"><b>🔮 AI 塔罗是什么</b><span>原理、玩法、与真人占卜的区别——抽牌前先弄清它能回答什么</span></a>
  </div>

  <p><a class="cta" href="${FORTUNE_URL('tarot_index')}">🔮 抽今日三牌阵（免注册） →</a></p>
  <p style="font-size:12.5px;color:var(--mut);margin-top:26px;border-top:1px solid var(--line);padding-top:14px">牌义口径：标准韦特塔罗大阿卡纳公共牌义体系；塔罗解读仅供娱乐与自我觉察，不构成任何决策建议。</p>
  <div data-house-ad="1"></div>
</div>
${tailScripts({ house: true, cta: false })}
</body>
</html>`;
  writePage('index.html', index, stat);

  console.log(`tarot pages: ${CARDS.length} cards (${stat.deep.length} deep: ${stat.deep.join(', ') || '-'}) + ${spreads.length} spread(s) + index`);
  if (CHECK) {
    if (stat.stale.length) { console.log('STALE (data changed but pages not rebuilt): ' + stat.stale.join(', ')); process.exit(1); }
    console.log('up to date (' + stat.same + ' pages)');
    return;
  }
  console.log(`written ${stat.written.length} (${stat.written.join(', ') || '-'}), unchanged ${stat.same}`);
  if (stat.written.length) console.log('next: 新地址 → sitemap-guides.xml 增补 + IndexNow；发布后跑 verify_page_links');
}

main();
