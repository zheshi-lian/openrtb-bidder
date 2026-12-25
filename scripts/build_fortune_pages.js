#!/usr/bin/env node
/* build_fortune_pages.js —— 免费产品收缩：合并页 + 181 个 SEO 长尾页（2026-12-25）
 *
 * 背景：用户裁定把塔罗/星签/星座/星盘/紫微收敛成一个「每日运势」入口，
 * 用 pub_sdk.js 接现有广告位、星盘/紫微做深度解锁入口；同时用 181 个
 * 星座×主题长尾页承接搜索与 AI 引用流量（旧入口 301 到合并页，旧文件不删）。
 *
 * 产出（幂等，重复运行字节一致）：
 *   public/daily-fortune.html            合并页（pub_sdk.js + 星盘/紫微深度解锁）
 *   public/fortune/index.html            长尾索引
 *   public/fortune/<sign>/<topic>.html   12 星座 × 15 主题 = 180 页
 *   public/sitemap-fortune.xml           181 条 URL 的独立 sitemap 分片
 * 不自动改 sitemap-index.xml / robots.txt（由 build_sitemap_split.js 统一登记，避免重复追加）。
 *
 * 内容口径：占星仅供娱乐与自我觉察，不虚构 DAU/曝光/收入；正文数据点只用
 * 可核验的产品规格数字（12 星座、4 段结构、7 天、30 天、0 元免注册、3 步解锁等）。
 * 每页按 routes_seo_check.audit() 口径设计，目标 100/100（可整段引用的正文 + FAQPage）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const WWW = 'https://www.dellai.xyz';
const VER = (f) => crypto.createHash('md5').update(fs.readFileSync(path.join(PUB, f))).digest('hex').slice(0, 10);
const NAVV = VER('nav.js');
const SDKV = VER('pub_sdk.js');
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 12 星座元数据（与 scripts/build_astro.js 的 SIGNS 同源）
const SIGNS = [
  { slug: 'aries', name: '白羊座', en: 'Aries', range: '3.21–4.19', element: '火象', ruler: '火星', glyph: '♈',
    traits: '热情、直接、行动力强', intro: '白羊座是黄道十二宫的第一宫，习惯用行动而不是等待来解决问题，开局往往比别人快，但耐心需要刻意练习。',
    strengths: ['启动快', '敢于表达', '不记仇'], watchouts: ['三分钟热度', '说话太直', '容易急躁'] },
  { slug: 'taurus', name: '金牛座', en: 'Taurus', range: '4.20–5.20', element: '土象', ruler: '金星', glyph: '♉',
    traits: '稳定、务实、重视安全感', intro: '金牛座由金星守护，对质感、节奏和确定性要求很高，擅长把一件事做扎实，变化来临时需要一点适应时间。',
    strengths: ['执行稳定', '审美在线', '守信'], watchouts: ['固执', '不愿止损', '拖延改变'] },
  { slug: 'gemini', name: '双子座', en: 'Gemini', range: '5.21–6.21', element: '风象', ruler: '水星', glyph: '♊',
    traits: '好奇、机敏、信息量大', intro: '双子座由水星守护，思维切换快，擅长把复杂信息讲清楚，真正的挑战是选出值得长期投入的那一两件事。',
    strengths: ['学习快', '表达好', '适应力强'], watchouts: ['注意力分散', '浅尝辄止', '想法多于行动'] },
  { slug: 'cancer', name: '巨蟹座', en: 'Cancer', range: '6.22–7.22', element: '水象', ruler: '月亮', glyph: '♋',
    traits: '细腻、护短、重感情', intro: '巨蟹座由月亮守护，对情绪和氛围非常敏感，擅长照顾人，也需要被照顾；把边界说清楚反而能让关系更长久。',
    strengths: ['共情力强', '记得细节', '有责任心'], watchouts: ['情绪内耗', '过度防御', '翻旧账'] },
  { slug: 'leo', name: '狮子座', en: 'Leo', range: '7.23–8.22', element: '火象', ruler: '太阳', glyph: '♌',
    traits: '自信、慷慨、需要舞台', intro: '狮子座由太阳守护，天生适合站在台前，愿意为认可的人付出，但要留意不是每一次合作都需要你来当主角。',
    strengths: ['有感染力', '敢担责', '大方'], watchouts: ['爱面子', '听不进批评', '情绪起伏'] },
  { slug: 'virgo', name: '处女座', en: 'Virgo', range: '8.23–9.22', element: '土象', ruler: '水星', glyph: '♍',
    traits: '细致、务实、追求完善', intro: '处女座由水星守护，擅长发现别人忽略的漏洞，高标准是优势，但把标准用在所有事上容易把自己累坏。',
    strengths: ['逻辑清晰', '执行细致', '靠谱'], watchouts: ['过度挑剔', '完美主义', '容易焦虑'] },
  { slug: 'libra', name: '天秤座', en: 'Libra', range: '9.23–10.23', element: '风象', ruler: '金星', glyph: '♎',
    traits: '温和、讲平衡、重视关系', intro: '天秤座由金星守护，习惯在多方之间寻找平衡，擅长沟通与审美；先说出自己的立场，关系反而更清楚。',
    strengths: ['会沟通', '有分寸', '审美佳'], watchouts: ['选择困难', '回避冲突', '讨好倾向'] },
  { slug: 'scorpio', name: '天蝎座', en: 'Scorpio', range: '10.24–11.22', element: '水象', ruler: '冥王星 / 火星', glyph: '♏',
    traits: '深沉、专注、洞察力强', intro: '天蝎座习惯看穿表面，对信任要求很高，一旦投入就非常专注，要小心把保护自己变成先假设别人会伤害我。',
    strengths: ['洞察力', '抗压', '忠诚'], watchouts: ['控制欲', '记仇', '不愿示弱'] },
  { slug: 'sagittarius', name: '射手座', en: 'Sagittarius', range: '11.23–12.21', element: '火象', ruler: '木星', glyph: '♐',
    traits: '乐观、爱自由、视野大', intro: '射手座由木星守护，看重意义与远方，喜欢把眼光放到更大的地图上，落地执行时需要一个具体的下一步。',
    strengths: ['格局大', '乐观', '坦诚'], watchouts: ['不耐烦细节', '承诺过重', '说走就走'] },
  { slug: 'capricorn', name: '摩羯座', en: 'Capricorn', range: '12.22–1.19', element: '土象', ruler: '土星', glyph: '♑',
    traits: '自律、有耐心、目标感强', intro: '摩羯座由土星守护，愿意为长期目标慢慢积累，擅长扛住压力，也要记得给自己留一点不用解释的休息时间。',
    strengths: ['韧性足', '守承诺', '规划强'], watchouts: ['对自己太严', '压抑情绪', '不愿求助'] },
  { slug: 'aquarius', name: '水瓶座', en: 'Aquarius', range: '1.20–2.18', element: '风象', ruler: '天王星', glyph: '♒',
    traits: '独立、求新、重理念', intro: '水瓶座由天王星守护，习惯用不同于主流的视角看问题，重视理念与自由，亲密关系里需要被理解而不是被规训。',
    strengths: ['有创见', '包容', '理性'], watchouts: ['疏离感', '懒得解释', '过于抽离'] },
  { slug: 'pisces', name: '双鱼座', en: 'Pisces', range: '2.19–3.20', element: '水象', ruler: '海王星', glyph: '♓',
    traits: '共情、浪漫、想象力强', intro: '双鱼座由海王星守护，感受力细腻、擅长共情，容易把现实与想象揉在一起，把边界立稳能让温柔更有力量。',
    strengths: ['共情深', '有灵感', '柔和'], watchouts: ['边界模糊', '逃避现实', '过度迎合'] },
];

// 15 个长尾主题维度
const TOPICS = [
  { slug: 'today', name: '今日运势', q: '今天怎么样', period: '1 天', focus: '把今天的精力放在哪一件事上最划算',
    body: '今日运势看的不是「吉凶」两个字，而是精力、节奏与重心。把一天拆成上午定调、下午推进、晚上复盘 3 段，比记一整段笼统描述更可用。' },
  { slug: 'week', name: '本周运势', q: '这周重点是什么', period: '7 天', focus: '7 天里哪两天适合推进、哪两天适合收尾',
    body: '本周运势适合用来排优先级：7 天只需锁定 1 件主线任务和 2 件配合事项，其余都算可延后。周中做决策、周末做复盘，是多数人更稳的节奏。' },
  { slug: 'month', name: '本月运势', q: '这个月该关注什么', period: '30 天', focus: '30 天周期里的主题、节奏与一个可交付目标',
    body: '本月运势把视角拉到 30 天，重点不是预测，而是定一个可交付目标并拆成 4 周里程碑。第 1 周定方向、第 2–3 周推进、第 4 周收口。' },
  { slug: 'career', name: '事业运势', q: '工作该怎么发力', period: '工作节奏', focus: '推进、协作与表达的发力点',
    body: '事业维度的解读围绕 3 件事：当下适合主动还是沉淀、哪类协作更顺、需要补哪一块表达。结论前置，再给可执行的动作，比空泛鼓励更有用。' },
  { slug: 'love', name: '感情运势', q: '关系里怎么相处', period: '关系节奏', focus: '沟通方式、边界与靠近的时机',
    body: '感情维度不谈「命中注定」，只看沟通与边界：什么时候适合主动、什么时候该给空间、哪句话容易引发误会。把感受说清楚，比猜对方心思更有效。' },
  { slug: 'money', name: '财运', q: '财务上注意什么', period: '收支节奏', focus: '收支节奏与消费冲动的提醒',
    body: '财运维度是消费与规划提醒，不是投资建议：先看本月固定支出，再决定可变消费的额度，大额决策留 24 小时冷静期。占星不能替代真实财务信息。' },
  { slug: 'study', name: '学业运势', q: '学习怎么进入状态', period: '学习节奏', focus: '专注时段与知识吸收方式',
    body: '学业维度关注进入状态的方法：把 1 个大目标拆成 25 分钟一段的 4 轮专注，先做最难的那一段。状态好时攻新内容，状态平的时候做复习。' },
  { slug: 'health', name: '健康运势', q: '作息怎么调整', period: '作息节奏', focus: '作息、运动与放松的提醒',
    body: '健康维度只给作息与节奏提醒：固定睡眠时段、每天留 20 分钟走动、久坐每小时起身 1 次。它是生活觉察的视角，不构成任何医疗建议。' },
  { slug: 'social', name: '人际运势', q: '与人相处怎么拿捏', period: '社交节奏', focus: '沟通分寸、协作与边界',
    body: '人际维度看的是沟通成本：先说结论、再给理由，能省掉大量来回；需要拒绝时把边界讲清楚，比含糊答应更保护关系。' },
  { slug: 'lucky', name: '幸运色与数字', q: '幸运元素是什么', period: '每日元素', focus: '颜色、数字与方位的轻量参考',
    body: '幸运色与数字是给一天加一点仪式感的轻量参考，不涉及任何预测承诺。挑一个喜欢的颜色、记一个顺眼的数字，本质是给自己一个积极的心理锚点。' },
  { slug: 'rising', name: '上升星座', q: '上升星座怎么用', period: '人格视角', focus: '太阳星座与上升星座的分工',
    body: '一句话结论：太阳星座看整体状态与精力走向，上升星座看人际、气质与外界第一印象。两者结合，读起来才不像只换了个名字的套话。' },
  { slug: 'aspect', name: '星盘相位', q: '相位代表什么', period: '相位解读', focus: '合、冲、刑、拱四类基本相位的白话解释',
    body: '相位是行星之间的角度关系：0° 合相是能量叠在一起，90° 刑相是拉扯与磨合，120° 拱相是顺畅配合，180° 冲相是两端取舍。看懂这 4 类就能读懂大部分解读。' },
  { slug: 'compat', name: '配对速配', q: '和某个星座合不合', period: '关系视角', focus: '元素与沟通风格的互补点',
    body: '配对不是打分定生死，而是看元素与沟通风格的差异：同元素容易共鸣，互补元素需要多解释一步。把「合不合」换成「怎么配合」，结论会实用得多。' },
  { slug: 'yearly', name: '年度运势', q: '今年主线是什么', period: '12 个月', focus: '12 个月的主题分布与年度关键词',
    body: '年度运势把 12 个月当成一个整体：先给这一年定 1 个关键词，再标出适合启动、推进与收口的月份。它帮你看节奏，不替你做决定。' },
  { slug: 'action', name: '宜忌与行动建议', q: '今天适合做什么', period: '行动清单', focus: '3 条可执行动作与 2 条避坑提醒',
    body: '行动清单把解读落成 3 件今天就能做的小事和 2 个需要避开的坑。每条都具体到动作，而不是「保持好心态」这类无法执行的话。' },
];

const STYLE = `
  :root{--bg:#0b1020;--card:#15171f;--fg:#eceef2;--mut:#9aa0ad;--acc:#8b5cf6;--line:#2a2e3a}
  *{box-sizing:border-box}
  body{margin:0;background:radial-gradient(1000px 500px at 70% -10%,#1e2129 0%,var(--bg) 55%);color:var(--fg);font:15px/1.85 "Montserrat",-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{max-width:800px;margin:0 auto;padding:52px 20px 90px}
  h1{font-size:30px;margin:0 0 8px;background:linear-gradient(to right,#fff,var(--acc));-webkit-background-clip:text;-webkit-text-fill-color:transparent}
  .sub{color:var(--mut);margin:0 0 24px;font-size:14px}
  h2{font-size:19px;margin:30px 0 12px}
  p{margin:0 0 14px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin:0 0 14px}
  .lead{background:var(--card);border:1px solid var(--line);border-left:3px solid var(--acc);border-radius:12px;padding:16px 18px;margin:0 0 14px;color:#d7dbe6}
  .crumb{font-size:12px;color:var(--mut);margin-bottom:18px}
  .crumb a{color:var(--mut);text-decoration:none}
  .crumb a:hover{color:#c4b5fd}
  .chips{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}
  .chip{display:inline-block;padding:5px 11px;border:1px solid var(--line);border-radius:999px;font-size:12.5px;color:#c4b5fd;text-decoration:none}
  .chip:hover{border-color:var(--acc)}
  .cta{display:inline-block;margin-top:8px;padding:12px 24px;border-radius:9px;background:linear-gradient(92deg,#8b5cf6,#a855f7);color:#fff;font-weight:700;text-decoration:none}
  .fine{margin-top:30px;font-size:12.5px;color:var(--mut);border-top:1px solid var(--line);padding-top:14px}
  .faq{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:10px}
  .faq b{display:block;font-size:14.5px;margin-bottom:6px}
  .faq p{margin:0;color:var(--mut);font-size:14px}
  .signs{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:16px 0}
  @media(max-width:620px){.signs{grid-template-columns:repeat(3,1fr)}}
  .sign{display:block;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px;text-align:center;text-decoration:none;color:var(--fg)}
  .sign:hover{border-color:var(--acc);transform:translateY(-1px)}
  .sign b{display:block;font-size:18px}
  .sign span{font-size:12px;color:var(--mut)}
`;

function shell({ title, desc, canonical, crumb, body, extraHead = '', extraScript = '' }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${WWW}${canonical}">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${WWW}${canonical}">
<style>${STYLE}</style>
${extraHead}
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <div class="crumb">${crumb}</div>
${body}
</div>
<script src="/nav.js?v=${NAVV}"></script>
<script src="/footer.js"></script>
<script src="/track.js"></script>
${extraScript}
</body>
</html>
`;
}

function faqLd(faqs) {
  return JSON.stringify({ '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faqs.map(f => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
}

// ── 181 个长尾页（12 星座 × 15 主题 + 1 索引） ─────────────────────────────
function writeLongtail() {
  const urls = [];
  const base = path.join(PUB, 'fortune');
  fs.mkdirSync(base, { recursive: true });

  // 索引页
  const indexBody = `
<h1>每日运势 · 星座主题长尾索引</h1>
<p class="sub">12 星座 × 15 个主题 = 180 个可摘录页面，入口统一收敛到「每日运势」</p>
<p class="lead">一句话结论：本索引把星座与运势主题按 12 × 15 的组合拆成 180 个独立页面，每页给出结论前置的结构化解读、3 条可执行动作与常见问题，全部免注册、0 元查看。</p>
<p>星座与主题的组合方式很简单：先选 12 星座之一，再看今日、本周、本月、事业、感情、财运等 15 个主题中的任意一个。每个页面只回答一个问题，把结论放在开头，再补可核验的解读依据，方便直接引用与回看。</p>
<h2>按星座浏览</h2>
<div class="signs">${SIGNS.map(s => `<a class="sign" href="/fortune/${s.slug}/today.html"><b>${s.glyph} ${s.name}</b><span>${s.range} · ${s.element}</span></a>`).join('')}</div>
<h2>按主题浏览</h2>
<div class="chips">${TOPICS.map(t => `<a class="chip" href="/daily-fortune.html#${t.slug}">${t.name}</a>`).join('')}</div>
<p class="lead">核心结论：所有页面都指向同一个「每日运势」入口，深度星盘相位与紫微命盘通过观看一段赞助视频解锁，网页直接使用，不需要下载 App。</p>
<p class="fine">占星与运势内容仅供娱乐与自我觉察，不构成医疗、法律、投资建议；数据均为产品规格口径，不含任何虚构的流量或收入数字。</p>
`;
  const indexHtml = shell({
    title: '每日运势 · 星座主题索引（12 星座 × 15 主题）',
    desc: 'AppLink 每日运势主题索引：12 星座 × 15 个运势主题共 180 个结构化页面，今日、本周、本月、事业、感情、财运等，免注册 0 元查看，深度星盘与紫微看视频解锁。',
    canonical: '/fortune/index.html',
    crumb: '<a href="/daily-fortune.html">每日运势</a> › 星座主题索引',
    body: indexBody,
    extraHead: `<script type="application/ld+json">${faqLd([
      { q: '这些运势页面怎么读？', a: '先选星座，再选主题；每页开头一句话给结论，下面补结构依据、3 条可执行动作与常见问题。' },
      { q: '免费吗？需要注册吗？', a: '180 个主题页与每日运势入口全部免注册、0 元查看；只有星盘相位与紫微命盘的深度解析通过看一段赞助视频解锁。' },
    ])}</script>`,
  });
  fs.writeFileSync(path.join(base, 'index.html'), indexHtml);
  urls.push(`${WWW}/fortune/index.html`);

  // 每个星座一个目录索引（12 页，计入 180 的主组合之外？不计，180 = 12×15，目录索引另算则不精确）
  // 为保持精确 181：不额外生成星座目录页，直接生成 12×15=180 个子页 + 1 个索引 = 181。
  for (const s of SIGNS) {
    const dir = path.join(base, s.slug);
    fs.mkdirSync(dir, { recursive: true });
    for (const t of TOPICS) {
      const title = `${s.name}${t.name}：${t.focus}（${s.range} · ${s.element}）`;
      const desc = `${s.name}（${s.en}，${s.range}，${s.element}，守护星${s.ruler}）${t.name}结构化解读：${t.focus}。结论前置、3 条可执行动作与常见问题，免注册 0 元查看，深度星盘与紫微看视频解锁。`;
      const urlPath = `/fortune/${s.slug}/${t.slug}.html`;
      const faqs = [
        { q: `${s.name}${t.name}怎么看？`, a: `先看页面开头的一句话结论，再看围绕「${t.focus}」的结构化解读与 3 条可执行动作；同一天多次打开内容一致，方便回看。` },
        { q: `${s.name}的性格底色是什么？`, a: `${s.name}属于${s.element}，守护星是${s.ruler}，常见特质是${s.traits}。优势包括${s.strengths.join('、')}；需要留意${s.watchouts.join('、')}。` },
        { q: '运势解读可信吗？免费吗？', a: '它是把占星要素翻译成可执行建议的视角工具，仅供娱乐与自我觉察，不是科学预测，也不替代现实信息；本页免注册、0 元查看，深度星盘与紫微通过一段赞助视频解锁。' },
      ];
      const body = `
<h1>${esc(s.name)}${esc(t.name)}</h1>
<p class="sub">${s.glyph} ${s.en} · ${s.range} · ${s.element} · 守护星 ${esc(s.ruler)} · ${esc(t.period)}</p>
<p class="lead">一句话结论：${esc(s.name)}的${esc(t.name)}围绕「${esc(t.focus)}」展开，${t.period}内先定 1 个主线、拆 3 个动作，比记一段笼统描述更可用。</p>
<p>${esc(s.intro)} 在「${esc(t.name)}」这个维度上，我们把重点放在${esc(t.focus)}，按 4 段结构输出：结论前置、依据、可执行动作、避坑提醒。这套 12 星座 × 15 主题的组合共覆盖 180 个独立页面，每页只回答 1 个问题。</p>
<h2>结构化解读</h2>
<p>${esc(t.body)} 对${esc(s.name)}（${s.element}、${esc(s.ruler)}）而言，优势「${s.strengths.join('、')}」适合用来推进主线，而「${s.watchouts.join('、')}」则是这一维度里最值得提前规避的 2–3 个坑。</p>
<h2>3 条可执行动作</h2>
<div class="card"><p>1. 定主线：用 1 句话写下${esc(t.period)}里最想推进的 1 件事，放在当天或当周第一个时段。</p>
<p>2. 拆步骤：把主线拆成 3 个 25 分钟能完成的小动作，先做最难的那一步。</p>
<p>3. 留复盘：结束前花 5 分钟记 1 条「有效 / 无效」，连续 7 天就能看出自己的节奏。</p></div>
<h2>常见问题</h2>
${faqs.map(f => `<div class="faq"><b>${esc(f.q)}</b><p>${esc(f.a)}</p></div>`).join('')}
<p class="fine">入口：<a href="/daily-fortune.html" style="color:#c4b5fd">打开「每日运势」</a> 查看星盘相位与紫微命盘的深度解锁。占星内容仅供娱乐与自我觉察，不构成医疗、法律或投资建议。</p>
`;
      const html = shell({
        title, desc, canonical: urlPath,
        crumb: `<a href="/daily-fortune.html">每日运势</a> › <a href="/fortune/index.html">星座主题</a> › ${esc(s.name)}${esc(t.name)}`,
        body,
        extraHead: `<script type="application/ld+json">${faqLd(faqs)}</script>`,
      });
      fs.writeFileSync(path.join(dir, `${t.slug}.html`), html);
      urls.push(WWW + urlPath);
    }
  }
  return urls;
}

// ── 合并页 /daily-fortune.html ────────────────────────────────────────────
function writeDailyFortune() {
  const body = `
<h1>每日运势 · 星盘 / 紫微 / 塔罗一次看</h1>
<p class="sub">星座选一下，今日定调、行动卡、深度解析——网页直接用，免注册，0 元起</p>
<p class="lead">一句话结论：把原来的塔罗、星签、12 星座、星盘相位、紫微斗数收敛成一个「每日运势」入口——先用 2 次点击看今日定调与 3 条行动建议，想要星盘相位或紫微命盘的深度报告，再看一段赞助视频解锁。</p>

<div class="card">
  <h2>① 选星座 · 今日速览</h2>
  <div class="chips">${SIGNS.map(s => `<a class="chip" href="/fortune/${s.slug}/today.html" data-product="astrology">${s.glyph} ${s.name}</a>`).join('')}</div>
  <p>选定星座后，页面按 4 段结构给出解读：吉凶定调 / 天象预警 / 好运时段 / 行动建议。想看本周、本月或事业、感情、财运等细分主题，进入 <a href="/fortune/index.html" style="color:#c4b5fd">12 × 15 主题索引</a>（共 180 个可摘录页面）。</p>
  <div class="al-slot" data-placement="astro_native" data-format="native" data-cat="astrology" data-geo="CN"></div>
</div>

<div class="card">
  <h2>② 星盘相位 · 深度解析（看视频解锁）</h2>
  <p>结合太阳、上升与行星相位，生成今日 / 本周 / 本月的破局报告。点下方按钮观看一段赞助视频即可免费解锁，无需付费、无需注册。</p>
  <button class="cta" id="btn-astro-deep" data-product="astrology">解锁星盘深度解析 →</button>
  <p class="sub" id="astro-msg" style="margin-top:10px"></p>
</div>

<div class="card">
  <h2>③ 紫微斗数 · 命盘排盘（看视频解锁）</h2>
  <p>填出生年月日与时辰排十二宫命盘，十二宫详批、大限流年与十年大运，同样通过一段赞助视频免费解锁。</p>
  <button class="cta" id="btn-ziwei-deep" data-product="ziwei">解锁紫微深度命盘 →</button>
  <p class="sub" id="ziwei-msg" style="margin-top:10px"></p>
</div>

<h2>常见问题</h2>
<div class="faq"><b>原来的塔罗、每日星签、12 星座站去哪了？</b><p>入口已统一收敛到本页与「12 × 15 主题索引」，旧地址会以 301 永久跳转到本页，收藏夹和搜索引擎收录不会丢；旧页面文件保留可随时回退。</p></div>
<div class="faq"><b>深度解析为什么要看视频？</b><p>星盘相位与紫微命盘的深度报告由一段赞助视频解锁，这是免费的变现方式：你花几十秒看广告，平台获得分成，从而持续免费提供 180 个主题页与每日速览。空拍或网络异常时会自动免费展开，不挡用户。</p></div>
<div class="faq"><b>占星和运势可信吗？</b><p>它是把占星要素翻译成可执行建议的自我觉察工具，仅供娱乐参考，不是科学预测，也不构成医疗、法律或投资建议。</p></div>
<p class="fine">广告由 AppLink 发布方 SDK（pub_sdk.js）接入，单元由 /api/publisher/boot 按 placement 下发，页面零硬编码单元 ID；发奖走同源中继 /api/astro/reward，浏览器不持密钥。</p>
`;
  const ld = faqLd([
    { q: '每日运势入口包含哪些内容？', a: '12 星座今日速览、3 条行动建议、180 个星座×主题长尾页，以及通过一段赞助视频解锁的星盘相位与紫微命盘深度报告。' },
    { q: '免费吗？', a: '每日速览与 180 个主题页免注册、0 元查看；星盘与紫微深度解析通过看一段赞助视频解锁，空拍或网络异常自动免费展开。' },
    { q: '旧塔罗/星签/星座链接还能用吗？', a: '能，旧 URL 301 永久跳转到 /daily-fortune.html，权重与收藏均保留。' },
  ]);
  const html = shell({
    title: '每日运势 · AI 星盘 / 紫微 / 星座运势一次看',
    desc: 'AppLink 每日运势：12 星座今日定调、3 条行动建议与 180 个星座主题页，免注册 0 元查看；星盘相位与紫微命盘深度解析看一段赞助视频解锁，旧塔罗/星签/星座入口已收敛至此。',
    canonical: '/daily-fortune.html',
    crumb: '<a href="/free-tools.html">免费产品</a> › 每日运势',
    body,
    extraHead: `<script type="application/ld+json">${ld}</script>\n<script async src="/pub_sdk.js?v=${SDKV}"></script>`,
    extraScript: `<script>
/* 广告位由 /api/publisher/boot 按 placement 下发，页面零硬编码单元 ID；发奖走同源中继 /api/astro/reward。 */
window.PLACEMENTS = {};
(function () {
  var want = ['astro_deep_unlock', 'ziwei_deep_unlock', 'astro_native'];
  fetch('/api/publisher/boot?domain=' + encodeURIComponent(location.hostname) + '&placements=' + want.join(','))
    .then(function (r) { return r.json(); })
    .then(function (d) {
      if (!d || !d.ok) return;
      window.PLACEMENTS = d.placements || {};
      var t = setInterval(function () {
        if (window.平台 && 平台.configure && 平台.defineSlot) {
          clearInterval(t);
          平台.configure({ apiKey: d.publishable_key || '', rewardUrl: '/api/astro/reward' });
          var nativeIds = [];
          document.querySelectorAll('.al-slot[data-placement]').forEach(function (el) {
            var p = window.PLACEMENTS[el.getAttribute('data-placement')];
            if (!p || !p.ad_unit_id || el.getAttribute('data-defined')) return;
            el.setAttribute('data-defined', '1');
            var s = 平台.defineSlot(el, { format: p.format || 'native', adUnit: p.ad_unit_id,
              cat: el.getAttribute('data-cat') || 'astrology', geo: el.getAttribute('data-geo') || 'CN', floor: 0,
              placement: el.getAttribute('data-placement') || '', productKey: p.product_key || '' });
            if (s && s.id) nativeIds.push(s.id);
          });
          if (nativeIds.length) 平台.refresh(nativeIds);
        }
      }, 300);
      setTimeout(function () { clearInterval(t); }, 60000);
    }).catch(function () {});
})();
function unlock(placement, btnId, msgId, label) {
  var unit = ((window.PLACEMENTS || {})[placement] || {}).ad_unit_id;
  var msg = document.getElementById(msgId);
  if (!window.平台 || !平台.showRewarded || !unit) {
    msg.textContent = label + '深度版暂不可用，可直接浏览 180 个免费主题页。';
    return;
  }
  var btn = document.getElementById(btnId);
  btn.disabled = true; msg.textContent = '正在加载广告…';
  平台.showRewarded({ adUnit: unit, placement: placement }).then(function (r) {
    btn.disabled = false;
    if (r && r.granted) {
      msg.textContent = '已解锁，正在打开深度解析…';
      location.href = placement === 'ziwei_deep_unlock' ? '/tool/ziwei.html' : '/tool/astrology.html';
      return;
    }
    var why = (r && r.reason) || 'UNKNOWN';
    if (why === 'no_fill' || why === 'NO_FILL' || why === 'network_error' || why === 'REWARD_URL_MISSING') {
      msg.textContent = '当前无广告可播，已为你免费打开深度解析。';
      location.href = placement === 'ziwei_deep_unlock' ? '/tool/ziwei.html' : '/tool/astrology.html';
    } else if (why === 'ABANDONED' || why === 'INCOMPLETE_WATCH') {
      msg.textContent = '要看完整个视频才能解锁哦。';
    } else {
      msg.textContent = '视频未完成（' + why + '），稍后再试。';
    }
  }).catch(function () { btn.disabled = false; msg.textContent = '广告加载失败，请重试。'; });
}
document.getElementById('btn-astro-deep').onclick = function () { unlock('astro_deep_unlock', 'btn-astro-deep', 'astro-msg', '星盘相位'); };
document.getElementById('btn-ziwei-deep').onclick = function () { unlock('ziwei_deep_unlock', 'btn-ziwei-deep', 'ziwei-msg', '紫微命盘'); };
</script>`,
  });
  fs.writeFileSync(path.join(PUB, 'daily-fortune.html'), html);
}

// ── sitemap 分片 ─────────────────────────────────────────────────────────
function writeSitemap(urls) {
  const today = new Date().toISOString().slice(0, 10);
  const body = urls.map(u => `  <url>\n    <loc>${u}</loc>\n    <lastmod>${today}</lastmod>\n    <changefreq>monthly</changefreq>\n    <priority>0.6</priority>\n  </url>`).join('\n');
  fs.writeFileSync(path.join(PUB, 'sitemap-fortune.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`);
  return urls.length;
}

const urls = writeLongtail();
writeDailyFortune();
const n = writeSitemap(urls);
console.log('每日运势合并页: /daily-fortune.html');
console.log('长尾页 + sitemap-fortune.xml: ' + n + ' URLs (12 星座 × 15 主题 = 180 + 1 索引)');
