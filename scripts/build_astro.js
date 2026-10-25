/* 生成 /astro/ 静态站：首页 + 12 个星座页。
 * 为什么静态生成：这些页面要能被搜索引擎抓到，不能依赖客户端渲染；
 * 生成后是纯 HTML，首屏不等待 JS，Cloudflare 也能直接缓存。
 *
 * 运行：node scripts/build_astro.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'public', 'astro');
const SITE = 'https://dellai.xyz';
const YEAR = new Date().getFullYear();

const SIGNS = [
  { slug: 'aries', name: '白羊座', en: 'Aries', range: '3.21 – 4.19', element: '火象', ruler: '火星', traits: '热情、直接、行动力强',
    intro: '白羊座是黄道十二宫的第一宫，习惯用行动而不是等待来解决问题。你对新事物有天然的兴趣，开局往往比别人快，但耐心需要刻意练习。',
    strengths: ['启动快', '敢于表达', '不记仇'], watchouts: ['三分钟热度', '说话太直', '容易急躁'] },
  { slug: 'taurus', name: '金牛座', en: 'Taurus', range: '4.20 – 5.20', element: '土象', ruler: '金星', traits: '稳定、务实、重视安全感',
    intro: '金牛座由金星守护，对质感、节奏和确定性有很高的要求。你擅长把一件事做扎实，但变化来临时，需要给自己一点适应时间。',
    strengths: ['执行稳定', '审美在线', '守信'], watchouts: ['固执', '不愿止损', '拖延改变'] },
  { slug: 'gemini', name: '双子座', en: 'Gemini', range: '5.21 – 6.21', element: '风象', ruler: '水星', traits: '好奇、机敏、信息量大',
    intro: '双子座由水星守护，思维切换快，擅长把复杂信息讲清楚。你的兴趣很广，真正的挑战是选出值得长期投入的那一两件事。',
    strengths: ['学习快', '表达好', '适应力强'], watchouts: ['注意力分散', '浅尝辄止', '想法多于行动'] },
  { slug: 'cancer', name: '巨蟹座', en: 'Cancer', range: '6.22 – 7.22', element: '水象', ruler: '月亮', traits: '细腻、护短、重感情',
    intro: '巨蟹座由月亮守护，对情绪和氛围非常敏感。你擅长照顾人，也需要被照顾；把边界说清楚，反而能让关系更长久。',
    strengths: ['共情力强', '记得细节', '有责任心'], watchouts: ['情绪内耗', '过度防御', '翻旧账'] },
  { slug: 'leo', name: '狮子座', en: 'Leo', range: '7.23 – 8.22', element: '火象', ruler: '太阳', traits: '自信、慷慨、需要舞台',
    intro: '狮子座由太阳守护，天生适合站在台前。你愿意为认可的人付出，但也要留意：不是每一次合作都需要你来当主角。',
    strengths: ['有感染力', '敢担责', '大方'], watchouts: ['爱面子', '听不进批评', '情绪起伏'] },
  { slug: 'virgo', name: '处女座', en: 'Virgo', range: '8.23 – 9.22', element: '土象', ruler: '水星', traits: '细致、务实、追求完善',
    intro: '处女座由水星守护，擅长发现别人忽略的漏洞。高标准是你的优势，但把标准用在所有人和所有事上，容易把自己累坏。',
    strengths: ['逻辑清晰', '执行细致', '靠谱'], watchouts: ['过度挑剔', '完美主义', '容易焦虑'] },
  { slug: 'libra', name: '天秤座', en: 'Libra', range: '9.23 – 10.23', element: '风象', ruler: '金星', traits: '温和、讲平衡、重视关系',
    intro: '天秤座由金星守护，习惯在多方之间寻找平衡。你擅长沟通和审美，但“都不得罪”有时会变成拖延；先说出自己的立场，关系反而更清楚。',
    strengths: ['会沟通', '有分寸', '审美佳'], watchouts: ['选择困难', '回避冲突', '讨好倾向'] },
  { slug: 'scorpio', name: '天蝎座', en: 'Scorpio', range: '10.24 – 11.22', element: '水象', ruler: '冥王星 / 火星', traits: '深沉、专注、洞察力强',
    intro: '天蝎座习惯看穿表面，对信任的要求很高。你一旦投入就非常专注，但要小心把“保护自己”变成“先假设别人会伤害我”。',
    strengths: ['洞察力', '抗压', '忠诚'], watchouts: ['控制欲', '记仇', '不愿示弱'] },
  { slug: 'sagittarius', name: '射手座', en: 'Sagittarius', range: '11.23 – 12.21', element: '火象', ruler: '木星', traits: '乐观、爱自由、视野大',
    intro: '射手座由木星守护，喜欢把目光放在更远的地方。你擅长给别人信心，但落地时需要一个具体的下一步，否则容易只剩口号。',
    strengths: ['乐观', '学习力强', '不拘小节'], watchouts: ['粗心', '承诺过满', '逃避细节'] },
  { slug: 'capricorn', name: '摩羯座', en: 'Capricorn', range: '12.22 – 1.19', element: '土象', ruler: '土星', traits: '克制、务实、长期主义',
    intro: '摩羯座由土星守护，习惯用结果说话。你能忍受别人受不了的慢，但别把“扛住”当成唯一选项，适时求助不会削弱你的可靠。',
    strengths: ['自律', '有规划', '抗压'], watchouts: ['过度紧绷', '不善表达', '只看结果'] },
  { slug: 'aquarius', name: '水瓶座', en: 'Aquarius', range: '1.20 – 2.18', element: '风象', ruler: '天王星 / 土星', traits: '独立、理性、想法超前',
    intro: '水瓶座由天王星守护，习惯从系统角度看问题。你不怕与众不同，但真正的创新需要有人愿意跟你一起落地，而不只是“想得不一样”。',
    strengths: ['独立思考', '接受新事物', '公平'], watchouts: ['疏离感', '固执己见', '情绪抽离'] },
  { slug: 'pisces', name: '双鱼座', en: 'Pisces', range: '2.19 – 3.20', element: '水象', ruler: '海王星 / 木星', traits: '浪漫、敏感、直觉强',
    intro: '双鱼座由海王星守护，对他人的情绪有很强的感受力。你的想象力是天赋，但需要边界和截止时间，才能把感觉变成作品。',
    strengths: ['有想象力', '共情', '包容'], watchouts: ['边界模糊', '逃避现实', '容易心软'] },
];

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function head({ title, desc, canonical, ogType = 'website', ogImage = '/astro/og.png', ogAlt = 'AI 星座运势 · 12 星座今日/本周/本月运势', extra = '' }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${canonical}">
<meta name="robots" content="index,follow,max-image-preview:large">
<meta name="theme-color" content="#0b0a1f">
<meta property="og:type" content="${ogType}">
<meta property="og:site_name" content="AI 星座运势">
<meta property="og:locale" content="zh_CN">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${SITE}${ogImage}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(ogAlt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${SITE}${ogImage}">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/astro/style.css">
${extra}
</head>`;
}

function header() {
  return `<header class="top"><div class="top-inner">
  <a class="brand" href="/astro/">✦ 星座运势<span>Astro</span></a>
  <nav aria-label="主导航">
    <a href="/astro/#all">十二星座</a>
    <a href="/astro/#faq">常见问题</a>
    <a href="https://dellai.xyz/tool/writing-assistant.html">AI 写作</a>
    <a href="https://dellai.xyz/tool/image-tool.html">AI 美图</a>
    <a href="https://dellai.xyz/free-tools.html">全部产品</a>
    <a href="https://dellai.xyz/home.html">AppLink</a>
  </nav>
</div></header>`;
}

function footer() {
  return `<footer class="site-footer"><div class="footer-inner">
  <div><strong>AI 星座运势</strong> · 内容由 AI 生成，仅供娱乐与自我觉察，不构成投资、医疗或情感决策建议。</div>
  <nav aria-label="页脚">
    <a href="/astro/">首页</a>
    <a href="https://dellai.xyz/tool/astrology.html">互动版生成</a>
    <a href="https://dellai.xyz/free-tools.html">全部免费产品</a>
    <a href="https://dellai.xyz/privacy.html">隐私政策</a>
    <a href="https://dellai.xyz/terms.html">服务条款</a>
    <a href="https://dellai.xyz/app-report.html">App 情报</a>
  </nav>
</div></footer>`;
}

function signLinks(active) {
  return `<div class="signs" id="all">` + SIGNS.map((s) =>
    `<a class="sign${s.slug === active ? ' on' : ''}" data-sign="${s.slug}" href="/astro/${s.slug}.html">${s.name}</a>`
  ).join('') + `</div>`;
}

function widget(sign) {
  return `<section class="panel" aria-label="生成运势">
  ${sign ? signLinks(sign.slug) : `<div class="signs">` + SIGNS.map((s) => `<a class="sign" data-sign="${s.slug}" href="/astro/${s.slug}.html">${s.name}</a>`).join('') + `</div>`}
  ${sign ? '' : `<label class="muted" for="signSel" style="font-size:13px">选择星座</label>
  <select id="signSel">` + SIGNS.map((s) => `<option value="${s.slug}">${s.name}</option>`).join('') + `</select>`}
  <div class="controls" style="margin-top:14px">
    <div class="tabs" role="tablist" aria-label="周期">
      <button class="on" data-period="daily" role="tab" aria-selected="true">今日</button>
      <button data-period="weekly" role="tab" aria-selected="false">本周</button>
      <button data-period="monthly" role="tab" aria-selected="false">本月</button>
    </div>
    <button class="primary" id="go">生成本期运势</button>
  </div>
  <div class="hint"><span id="today"></span> · 免费 · 无需注册 · 同一天不会重复生成</div>
</section>
<div id="out" aria-live="polite"></div>
<section class="panel" id="historyBox" hidden>
  <h2 class="section-title">最近看过</h2>
  <ul class="history" id="historyList"></ul>
</section>`;
}

function houseAd() {
  return `<aside class="house-ad" aria-label="赞助">
  <span class="ad-label">赞助</span>
  <div><strong>你在做出海 App？</strong>
    <p>免费查任意 App 的广告 SDK 与变现平台，或给落地页做一次 SEO / GEO 体检。</p>
    <a href="https://dellai.xyz/app-report.html" target="_blank" rel="noopener">App 情报查询 →</a>
    <a href="https://dellai.xyz/tool/seo-check.html" target="_blank" rel="noopener">落地页体检 →</a>
  </div>
</aside>`;
}

function faqBlock(items) {
  return `<section class="panel" id="faq"><h2 class="section-title">常见问题</h2>` +
    items.map((f) => `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('') +
    `</section>`;
}

function jsonLd(obj) {
  return `<script type="application/ld+json">${JSON.stringify(obj)}</script>`;
}

// ── 首页 ───────────────────────────────────────────────
const homeFaq = [
  { q: '星座运势是免费的吗？', a: '免费，不需要注册。每天可以查看今日、本周、本月运势，同一天同一星座只生成一次。' },
  { q: '运势内容是怎么生成的？', a: '根据星座性格、元素、守护星与当天日期，由 AI 生成一段结构化的解读，包含整体、事业、感情、财运、健康与幸运元素。' },
  { q: '可以分享给朋友吗？', a: '可以。生成后点“分享给朋友”，会分享对应星座的页面链接；对方打开即可查看自己的运势。' },
  { q: '运势能作为决策依据吗？', a: '不能。内容仅供娱乐与自我觉察，不构成投资、医疗、法律或情感决策建议。' },
];

const homeJson = [
  { '@context': 'https://schema.org', '@type': 'WebApplication', name: 'AI 星座运势', url: SITE + '/astro/',
    applicationCategory: 'LifestyleApplication', operatingSystem: 'Web', inLanguage: 'zh-CN',
    description: '选择星座生成今日、本周、本月运势，包含事业、感情、财运与健康建议。',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
    publisher: { '@type': 'Organization', name: 'AppLink', url: SITE } },
  { '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: homeFaq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
];

const home = `${head({
  title: 'AI 星座运势 · 今日/本周/本月运势免费生成',
  desc: '12 星座今日运势、本周运势、本月运势免费查看。包含整体、事业、感情、财运、健康与幸运元素，AI 生成，可分享、可回看。',
  canonical: SITE + '/astro/',
  extra: jsonLd(homeJson),
})}
<body data-page="home">
${header()}
<main>
  <section class="hero">
    <div class="eyebrow">AI 占星 · 免费 · 无需注册</div>
    <h1>AI 星座运势</h1>
    <p class="sub">选一个星座，生成今天、本周或本月的专属运势。可分享、可回看，每天更新。</p>
  </section>

  ${widget(null)}

  <section class="panel">
    <h2 class="section-title">12 星座，各自的主页</h2>
    <p class="muted">每个星座都有独立页面：性格、元素、守护星，以及当天的运势入口。</p>
    ${signLinks(null)}
  </section>

  <section class="panel">
    <h2 class="section-title">怎么用</h2>
    <ol class="muted">
      <li>选择星座与周期（今日 / 本周 / 本月）。</li>
      <li>点“生成本期运势”，几秒后得到一段完整解读。</li>
      <li>点“分享给朋友”生成星座页链接；下次打开可直接从“最近看过”恢复。</li>
    </ol>
  </section>

  ${faqBlock(homeFaq)}
  ${houseAd()}
</main>
${footer()}
<script src="/astro/app.js" defer></script>
</body></html>`;

// ── 星座页 ─────────────────────────────────────────────
function signPage(s) {
  const title = `${s.name}今日运势 · ${s.range} · 本周/本月运势`;
  const desc = `${s.name}（${s.en}，${s.range}）今日运势、本周运势、本月运势。${s.traits}。包含整体、事业、感情、财运、健康与幸运元素，AI 生成，免费查看。`;
  const faq = [
    { q: `${s.name}今天的运势怎么看？`, a: `在上方选择「今日」，点生成即可看到${s.name}今天的整体状态、事业/学业、感情、财运、健康与幸运元素。同一天再次打开会直接读取已生成内容。` },
    { q: `${s.name}的性格特点是什么？`, a: `${s.name}属于${s.element}，守护星是${s.ruler}，常见特质是${s.traits}。优势包括${s.strengths.join('、')}；需要留意${s.watchouts.join('、')}。` },
    { q: '运势内容是免费的吗？', a: '免费，不需要注册。内容由 AI 生成，仅供娱乐与自我觉察，不构成投资、医疗或情感决策建议。' },
  ];
  const ld = [
    { '@context': 'https://schema.org', '@type': 'FAQPage',
      mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'AI 星座运势', item: SITE + '/astro/' },
        { '@type': 'ListItem', position: 2, name: `${s.name}运势`, item: `${SITE}/astro/${s.slug}.html` },
      ] },
  ];

  return `${head({
    title,
    desc,
    canonical: `${SITE}/astro/${s.slug}.html`,
    ogType: 'article',
    ogImage: `/astro/og-${s.slug}.png`,
    ogAlt: `${s.name}运势 · ${s.range} · 今日/本周/本月`,
    extra: jsonLd(ld),
  })}
<body data-page="sign" data-sign="${s.slug}">
${header()}
<main>
  <section class="hero">
    <div class="eyebrow">${s.en} · ${s.range} · ${s.element}</div>
    <h1>${s.name}今日运势</h1>
    <p class="sub">查看${s.name}今天、本周、本月的整体状态，以及事业、感情、财运与健康建议。</p>
  </section>

  ${widget(s)}

  <section class="panel">
    <h2>${s.name}（${s.en}）是什么样的人？</h2>
    <p>${s.intro}</p>
    <div class="facts">
      <div><span>日期</span><b>${s.range}</b></div>
      <div><span>元素</span><b>${s.element}</b></div>
      <div><span>守护星</span><b>${s.ruler}</b></div>
      <div><span>关键词</span><b>${s.traits}</b></div>
    </div>
    <div class="two-col">
      <div><h3>常见优势</h3><ul>${s.strengths.map((x) => `<li>${x}</li>`).join('')}</ul></div>
      <div><h3>需要留意</h3><ul>${s.watchouts.map((x) => `<li>${x}</li>`).join('')}</ul></div>
    </div>
  </section>

  ${faqBlock(faq)}

  <section class="panel">
    <h2>查看其他星座</h2>
    <div class="links">${SIGNS.filter((x) => x.slug !== s.slug).map((x) => `<a href="/astro/${x.slug}.html">${x.name}运势</a>`).join('')}</div>
  </section>

  ${houseAd()}
</main>
${footer()}
<script src="/astro/app.js" defer></script>
</body></html>`;
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'index.html'), home, 'utf8');
SIGNS.forEach((s) => fs.writeFileSync(path.join(OUT, s.slug + '.html'), signPage(s), 'utf8'));

// 独立 sitemap：主 sitemap.xml 由平台维护，这里只负责 /astro/ 子树
const urls = [SITE + '/astro/', ...SIGNS.map((s) => `${SITE}/astro/${s.slug}.html`)];
const sm = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${u}</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod><changefreq>daily</changefreq><priority>${u.endsWith('/astro/') ? '1.0' : '0.8'}</priority></url>`).join('\n')}
</urlset>
`;
fs.writeFileSync(path.join(OUT, 'sitemap.xml'), sm, 'utf8');

console.log('built', urls.length, 'pages →', OUT);
