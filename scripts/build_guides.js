/* 生成 /guide/ 静态品类定义页 ×4（2026-11-05 内容批产①）。
 * 为什么做：自然流量调研（dellai-organic-traffic-plan-20261105）确认三条渠道里
 * AI 答案引擎权重最高（无备案歧视、Perplexity 占站外引用 59%）——AI 引擎最爱引用
 * 「定义 + 原理 + FAQ」结构的内容页。工具页是交互页不利引用，定义页就是给引用造的。
 * 真实数据口径：塔罗 22 张大阿卡纳库、星签 27 条签文、12 星座×3 周期、美图 9 风格、
 * 写作 6 场景——引用数字必须与代码一致，勿编造。
 * 运行：node scripts/build_guides.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const OUT = path.join(__dirname, '..', 'public', 'guide');
const SITE = 'https://dellai.xyz';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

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

function page(g) {
  const faqHtml = g.faqs.map(f =>
    `<details><summary>${esc(f.q)}</summary><p>${esc(f.a)}</p></details>`).join('\n  ');
  const toolsHtml = g.tools.map(t =>
    `<a class="tool" href="${t.href}"><b>${esc(t.name)}</b><span>${esc(t.desc)}</span></a>`).join('\n    ');
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(g.title)}</title>
<meta name="description" content="${esc(g.desc)}">
<link rel="canonical" href="${SITE}/guide/${g.slug}.html">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(g.title)}">
<meta property="og:description" content="${esc(g.desc)}">
<meta property="og:url" content="${SITE}/guide/${g.slug}.html">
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
  ol,ul{margin:0 0 14px;padding-left:22px}
  li{margin-bottom:6px}
  details{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin-bottom:10px}
  summary{cursor:pointer;font-weight:700;font-size:14.5px}
  details p{color:var(--mut);margin:10px 0 2px;font-size:14px}
  .tools{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:6px}
  @media(max-width:620px){.tools{grid-template-columns:1fr}}
  .tool{display:block;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px;text-decoration:none;color:var(--fg);transition:.15s}
  .tool:hover{border-color:var(--acc);transform:translateY(-1px)}
  .tool b{display:block;margin-bottom:4px}
  .tool span{font-size:12.5px;color:var(--mut)}
  .cta{display:inline-block;margin-top:6px;padding:11px 22px;border-radius:9px;background:linear-gradient(92deg,#8b5cf6,#a855f7);color:#fff;font-weight:700;text-decoration:none}
  .fine{margin-top:26px;font-size:12.5px;color:var(--mut);border-top:1px solid var(--line);padding-top:14px}
  .crumb{font-size:12px;color:var(--mut);margin-bottom:18px}
  .crumb a{color:var(--mut);text-decoration:none}
</style>
<script type="application/ld+json">${faqLd(g.faqs)}</script>
<script type="application/ld+json">
{"@context":"https://schema.org","@type":"BreadcrumbList","itemListElement":[
{"@type":"ListItem","position":1,"name":"免费产品","item":"${SITE}/free-tools.html"},
{"@type":"ListItem","position":2,"name":"${esc(g.crumb)}","item":"${SITE}/guide/${g.slug}.html"}]}
</script>
</head>
<body>
<div id="applink-nav" style="min-height:56px"></div>
<div class="wrap">
  <div class="crumb"><a href="/free-tools.html">免费产品</a> › ${esc(g.crumb)}</div>
  <h1>${esc(g.h1)}</h1>
  <p class="sub">${esc(g.sub)}</p>

  <div class="def">${g.def}</div>

  <h2>${esc(g.howTitle)}</h2>
  <ol>
    ${g.how.map(s => `<li>${s}</li>`).join('\n    ')}
  </ol>

  <h2>${esc(g.diffTitle)}</h2>
  ${g.diff}

  <h2>${esc(g.whenTitle)}</h2>
  <ul>
    ${g.when.map(s => `<li>${s}</li>`).join('\n    ')}
  </ul>

  <h2>常见问题</h2>
  ${faqHtml}

  <h2>免费试一试</h2>
  <div class="tools">
    ${toolsHtml}
  </div>
  <p style="margin-top:18px"><a class="cta" href="${g.ctaHref}">${esc(g.ctaText)} →</a></p>

  <p class="fine">${esc(g.fine)}</p>
</div>
<script src="/nav.js"></script>
<script src="/footer.js"></script>
<script src="/track.js" data-app="guide" defer></script>
</body>
</html>`;
}

const GUIDES = [
  {
    slug: 'ai-tarot',
    crumb: 'AI 塔罗指南',
    title: 'AI 塔罗是什么？原理、玩法与边界（附免费在线工具）',
    h1: 'AI 塔罗是什么',
    sub: '原理 · 玩法 · 与真人占卜的区别 · 常见问题',
    desc: 'AI 塔罗用人工智能解读塔罗牌面：抽牌、结合你的问题生成结构化解读。本文讲清它怎么工作、什么时候用、和真人塔罗师的区别，并附免费免注册的在线工具。',
    def: '<b>AI 塔罗，是用人工智能代替塔罗师完成「抽牌 → 解读」的在线工具。</b>你提出一个问题（也可以不问），系统从标准塔罗牌库中抽出一张或三张牌，再由 AI 把牌面的正逆位、象征含义与你的问题语境结合，生成一段结构化的解读——通常包含牌面含义、处境分析与可执行的建议。',
    howTitle: '它是怎么工作的',
    how: [
      '<b>抽牌：</b>系统从标准大阿卡纳牌库中随机抽牌。正规实现会做「当日确定性」——同一天同一设备抽到的牌相同，给这一天一个固定主题，而不是无限重抽刷到满意为止。',
      '<b>结合问题：</b>你在抽牌前可以写下一句话问题（如「这周的工作节奏该怎么安排」）。AI 会把问题语境纳入解读，而不是给你一段谁都能用的套话。',
      '<b>结构化解读：</b>输出通常包含牌名与正逆位、象征含义、结合问题的处境分析、以及一条今天就能做的行动建议。好解读的标志是「具体」——落到行为，而不是停在玄学形容词。',
      '<b>深入解锁（可选）：</b>不少工具用「看一段赞助视频解锁深度解读」的模式维持免费——这也是 AppLink 塔罗保持零付费的方式。',
    ],
    diffTitle: '和真人塔罗师有什么区别',
    diff: `<p>真人塔罗的价值在于仪式感、对话与陪伴：牌师会追问你的处境，帮你把模糊的情绪聊清楚。AI 塔罗换来了三样东西——<b>即时</b>（几秒出解读）、<b>免费</b>、<b>无评判</b>（有些问题你不好意思开口问人）。</p>
  <p>合理的定位是：<b>塔罗是一面镜子，不是预言。</b>它帮你把注意力聚焦到当前真正在意的问题上；AI 把这面镜子变得更便宜、更随手。重大决策请永远结合现实信息自己判断。</p>`,
    whenTitle: '什么时候用它最合适',
    when: [
      '<b>每日一抽</b>：当一天的「主题锚点」，像翻日历一样给自己一个觉察的切入点。',
      '<b>三牌阵</b>：过去 / 现在 / 未来的结构，适合梳理一件正在纠结的事的来龙去脉。',
      '<b>决策前自问</b>：不是问「会不会成功」，而是问「我在这件事里回避了什么」——这类问题 AI 解读反而更直接。',
    ],
    faqs: [
      { q: 'AI 塔罗准吗？', a: '塔罗本身不是预测工具，而是聚焦问题的自我觉察工具。AI 塔罗的「准」，指的是解读能否命中你的真实处境——这取决于牌面含义与你的问题是否具体。把它当视角，不要当答案。' },
      { q: '免费吗？需要注册吗？', a: 'AppLink 的 AI 塔罗完全免费、免注册：网页打开即用，每日一抽与三牌阵都不收费，深度解读通过观看一段赞助视频解锁，不需要付钱。' },
      { q: '我提的问题会被保存吗？', a: 'AppLink 塔罗不会保存你输入的问题正文，只记录匿名的「打开 / 抽牌 / 翻牌 / 分享」等事件用于改进产品，详见隐私政策。' },
      { q: '每天抽到的牌会变吗？', a: '每日一抽是当天固定的：同一设备同一天重复打开看到同一张牌。这是刻意设计——给一天一个主题，而不是无限重抽到满意为止。' },
    ],
    tools: [
      { name: '🔮 AI 塔罗 · 每日一抽', href: '/tool/tarot.html', desc: '每天一张牌，翻面即解读；三牌阵看过去/现在/未来' },
      { name: '📜 每日星签 · 撕一页', href: '/tool/star-cal.html', desc: '纸质撕页质感的每日吉凶签，27 条签文带宜忌' },
    ],
    ctaHref: '/tool/tarot.html',
    ctaText: '免费抽今天的牌（免注册）',
    fine: '内容由 AI 生成，仅供娱乐与自我觉察，不构成任何决策建议。AppLink · dellai.xyz',
  },
  {
    slug: 'ai-astrology',
    crumb: 'AI 星座运势指南',
    title: 'AI 星座运势是什么？生成原理与正确打开方式（附免费工具）',
    h1: 'AI 星座运势是什么',
    sub: '生成因子 · 怎么读 · 与报纸运势的区别 · 常见问题',
    desc: 'AI 星座运势不是复制粘贴的太阳星座套话：它结合行运天象与议题生成结构化解读。本文讲清生成原理、四段式读法，并附免费免注册的在线工具。',
    def: '<b>AI 星座运势，是用人工智能把占星要素翻译成个人化建议的在线工具。</b>传统报刊运势是「一个星座一段话，所有人读到的都一样」；AI 版本会结合你的星座、你要的时间周期（今日/本周/本月）与关注议题（事业、感情、决策……），生成结构化的、能落到行动的解读。',
    howTitle: '它是怎么生成的',
    how: [
      '<b>占星要素层：</b>太阳星座的性格底色、元素与守护星，加上当天的行星行运（比如水星逆行、月相变化）构成基础语境。',
      '<b>结构层：</b>靠谱的 AI 运势不是一段散文，而是固定结构——AppLink 的输出是「吉凶定调 / 天象预警 / 好运时段 / 解锁预告」四段，每段对应一种可执行的用法。',
      '<b>议题层：</b>你可以选议题（人际社交 / 决策纠结 / 情绪能量 / 自我成长），同一星座在不同议题下读到的侧重完全不同。',
      '<b>语言层：</b>AI 负责把占星术语翻译成白话，并给出「今天可以做什么」的具体动作，而不是「保持好心情」这类空话。',
    ],
    diffTitle: '和报纸 / App 推送运势的区别',
    diff: `<p>报纸运势是同一星座一千万人读同一句话；App 推送通常也是编辑预先写好的内容轮播。<b>AI 生成运势的差异在于：结构更细、能按议题切换、每天结合真实天象</b>——以及它是即时生成的，可以追问不同周期（今日 / 本周 / 本月）。</p>
  <p>边界也要说清楚：<b>运势是视角，不是答案。</b>它适合用来安排一天的重心、预演可能的状态起伏，不适合用来做财务、医疗或感情的重大决定。</p>`,
    whenTitle: '什么时候读它最合适',
    when: [
      '<b>早上 30 秒</b>：看「吉凶定调」与「好运时段」，决定今天先做要紧事还是先做容易事。',
      '<b>切换议题</b>：明天有重要谈话？切到「人际社交」议题重读一遍，拿到针对关系的建议。',
      '<b>周日晚</b>：读本周趋势，把「警惕点」写进日程，比鸡汤式周运势实用得多。',
    ],
    faqs: [
      { q: 'AI 生成的星座运势可信吗？', a: '它比固定文案更细、更贴语境，但占星不是科学，运势仅供娱乐与自我觉察。把它当作安排一天重心的视角工具，不要用它替代现实信息做重大决定。' },
      { q: '为什么 AI 版本比 App 推送的运势好用？', a: '两个原因：一是结构化——每段对应一种用法（定调/预警/时段/行动），二是可交互——能选周期与议题，同一星座不同议题读到的侧重不同。' },
      { q: '免费吗？', a: 'AppLink 的 AI 星座运势免费、免注册：12 星座 × 今日/本周/本月全部免费生成，深度相位破局报告通过观看一段赞助视频解锁，不需要付费。' },
      { q: '太阳星座准还是上升星座准？', a: '看用途：运势类内容以太阳星座为主（它代表整体状态与精力走向）；人际与内心议题上升星座的参考价值更高。AppLink 星盘相位工具支持两者结合的深度解析。' },
    ],
    tools: [
      { name: '✦ AI 星盘相位 · 深度版', href: '/tool/astrology.html', desc: '行星相位解析 + 破局行动卡，偏心理觉察' },
      { name: '☾ 12 星座站 · 吉凶预警版', href: '/tool/astro/', desc: '每个星座独立页，今日/本周/本月 + 星座速配' },
    ],
    ctaHref: '/tool/astro/',
    ctaText: '免费生成我的星座运势',
    fine: '内容由 AI 生成，仅供娱乐与自我觉察，不构成任何决策建议。AppLink · dellai.xyz',
  },
  {
    slug: 'ai-ziwei',
    crumb: 'AI 紫微斗数指南',
    title: 'AI 紫微斗数排盘是什么？输入什么、输出什么、边界在哪',
    h1: 'AI 紫微斗数是什么',
    sub: '排盘原理 · 输入输出 · 与人工论命的区别 · 常见问题',
    desc: 'AI 紫微斗数把传统「排盘 → 论命」流程搬到线上：填一次生日自动排命盘，AI 生成性格、流年与大运解读。本文讲清原理、输入要求与边界。',
    def: '<b>AI 紫微斗数，是用程序完成「排盘」、用 AI 完成「解读」的在线命理工具。</b>传统流程里，排盘（定十二宫、安星曜）是体力活，论命是经验活；AI 版本把前者交给精确的算法——你填一次出生信息，几秒得到一张完整的命盘，再由 AI 把命宫主星、四化与大限流年翻译成白话解读。',
    howTitle: '它需要什么输入、给你什么输出',
    how: [
      '<b>输入四项：</b>出生日期、出生时辰（两小时一辰，紫微以命宫为核心，时辰精度直接影响盘面）、历法（公历/农历）、性别。时辰不确定时，正规工具会提供「不清楚」选项并明确标注精度限制。',
      '<b>排盘层：</b>算法按紫微斗数规则定命宫、安十四主星与辅星，这一步是确定性的数学，不存在「AI 猜」。',
      '<b>解读层：</b>AI 把盘面结构翻译成结构化解读——命宫主星的性格底色、当下大限（十年运）的重心、流年提醒，以及「当前最该注意的一件事」这类可执行建议。',
      '<b>关注方向可选：</b>综合 / 事业财运 / 感情人际 / 健康提醒 / 当下决策，同一张盘不同侧重。',
    ],
    diffTitle: '和人工论命的区别与边界',
    diff: `<p>人工论命的价值在对话与个案经验；AI 版本的优势是<b>免费、即时、口径一致</b>——同一张盘给同一套逻辑，不会因为你是谁而改变说法。它做不到的：真人是根据你的反馈不断校准的，AI 是一次性生成。</p>
  <p><b>边界必须说清：</b>命理风格解读仅供娱乐与自我觉察，不构成任何决策、投资或医疗建议；重大决定请结合现实信息自己判断。正规工具会把这个声明放在结果页，而不是藏在页脚。</p>`,
    whenTitle: '什么时候用它',
    when: [
      '<b>第一次接触紫微</b>：先用免费排盘看懂自己的命宫主星，再决定要不要深入。',
      '<b>流年节点</b>：换工作、搬迁、关系变化前，看一眼大限与流年重心，作为自我梳理的框架。',
      '<b>给朋友「看盘」</b>：生成分享图发群里，比转发星座文有话题得多。',
    ],
    faqs: [
      { q: 'AI 紫微斗数排盘准吗？', a: '排盘部分是确定性算法，和任何紫微软件一致，准不准取决于你输入的出生时辰是否精确（两小时一辰）。解读部分是 AI 生成的风格化内容，仅供娱乐与自我觉察。' },
      { q: '出生时辰不知道怎么办？', a: '正规工具会提供「不清楚」选项，并在结果里明确标注精度限制——命宫以时辰为准，时辰不确定时解读会侧重不依赖时辰的部分。AppLink 紫微工具就是这样处理的。' },
      { q: '免费吗？', a: 'AppLink 的 AI 紫微斗数免费、免注册：排盘与命盘概览直接免费展开，十二宫完整详批通过观看一段赞助视频解锁，不付费。' },
      { q: '和八字算命是一回事吗？', a: '不是。八字以出生年月日时的天干地支为核心（四柱），紫微斗数以出生时辰定十二宫安星为核心。两者体系不同，紫微的解读颗粒度更偏「宫位与星曜」。' },
    ],
    tools: [
      { name: '✦ AI 紫微斗数', href: '/tool/ziwei.html', desc: '填一次生日排命盘：性格 → 流年 → 十年大运' },
      { name: '✧ AI 星盘相位（西洋）', href: '/tool/astrology.html', desc: '偏好西洋占星？行星相位 + 心理破局视角' },
    ],
    ctaHref: '/tool/ziwei.html',
    ctaText: '免费排我的紫微命盘',
    fine: '命理风格解读仅供娱乐与自我觉察，不构成任何决策、投资或医疗建议。AppLink · dellai.xyz',
  },
  {
    slug: 'ai-natal-chart',
    crumb: 'AI 星盘相位指南',
    title: 'AI 星盘分析是什么？行星相位白话拆解（附免费排盘工具）',
    h1: 'AI 星盘分析是什么',
    sub: '相位原理 · 白话对照 · 怎么用 · 常见问题',
    desc: 'AI 星盘分析用人工智能解读本命盘中的行星相位：合、刑、冲、拱不再是一堆术语，而是「你的能量在哪顺畅、在哪较劲」的白话拆解。附免费在线工具。',
    def: '<b>AI 星盘分析，是用人工智能解读本命盘（Natal Chart）的在线工具。</b>星盘是你出生那一刻天空中行星位置的地图；「相位」指行星之间的角度关系——它们决定两股能量是互相成全还是互相较劲。AI 的作用，是把合、刑、冲、拱这些术语翻译成「你性格里哪两股力量在拉扯、怎么共处」的白话。',
    howTitle: '相位：星盘里最有信息量的部分',
    how: [
      '<b>合相（0°）：</b>两颗行星挤在同一位置——能量融合。比如水星合金星：说话自带分寸感，表达与审美互相加分。',
      '<b>刑相（90°）：</b>两股能量互相较劲——成长最快的摩擦点。月亮刑土星常被解读为「情感表达受现实责任压制」：不是不会爱，是总觉得先扛事、再谈感受。',
      '<b>冲相（180°）：</b>两股力量对拉——人生主题级别的选择题。它不坏，它说明你这一生有一门必修课。',
      '<b>拱相（120°）：</b>天然顺畅的天赋区——但太顺的通道容易被忽略，AI 解读会提醒你「这是你习以为常、别人羡慕的部分」。',
      '<b>AI 的角色：</b>把上面这些术语组合，结合你的星座与议题，生成「今日相位竞速」式的可执行建议——这也是 AppLink 星盘工具输出「破局行动卡」的逻辑。',
    ],
    diffTitle: '和 App 里「太阳星座」的区别',
    diff: `<p>太阳星座只占星盘的十二分之一。<b>相位才是「为什么同一个星座的人差别那么大」的答案</b>：同一颗太阳，月亮刑土星和月亮拱木星的人，情绪处理方式完全不同。AI 星盘工具读的是这张完整的地图，而不是一个坐标。</p>`,
    whenTitle: '什么时候用它',
    when: [
      '<b>自我觉察</b>：比「我是天蝎座」细一个量级的自我描述，适合想做性格梳理的人。',
      '<b>关系议题</b>：把两人的出生信息各排一次盘，对比相位侧重，比「星座配对指数」有营养。',
      '<b>每日破局</b>：今天的相位竞速 + 三张行动卡，把玄学落到「今天做哪三件小事」。',
    ],
    faqs: [
      { q: 'AI 星盘分析需要出生时间吗？', a: '星盘分析不强制精确到分钟：行星相位以日期计算为主，但上升星座与宫位需要出生时间。AppLink 的星盘相位工具只需星座与周期即可生成相位解读，降低了门槛。' },
      { q: '相位刑冲多是不是命不好？', a: '不是。刑冲是「摩擦点」，也是成长最快的通道；拱相是天赋区但容易被躺平浪费。现代占星把相位看作能量分布，不分好坏。' },
      { q: '和八字 / 紫微有什么区别？', a: '西洋占星看行星角度关系（相位），紫微斗数看十二宫安星，八字看天干地支四柱。三者体系不同，选顺眼的那个深入即可——都是自我觉察的框架。' },
      { q: '免费吗？', a: 'AppLink 的 AI 星盘相位工具免费、免注册：今日/本周运势与破局行动卡免费，心理相位破局报告通过观看一段赞助视频解锁，不付费。' },
    ],
    tools: [
      { name: '✦ AI 星盘相位', href: '/tool/astrology.html', desc: '相位竞速 + 破局行动卡，偏心理觉察' },
      { name: '✦ AI 紫微斗数（东方体系）', href: '/tool/ziwei.html', desc: '十二宫命盘 + 流年大运，东方对照系' },
    ],
    ctaHref: '/tool/astrology.html',
    ctaText: '免费解析我的星盘相位',
    fine: '内容由 AI 生成，仅供娱乐与自我觉察，不构成任何决策建议。AppLink · dellai.xyz',
  },
];

fs.mkdirSync(OUT, { recursive: true });
for (const g of GUIDES) {
  fs.writeFileSync(path.join(OUT, g.slug + '.html'), page(g));
  console.log('✓', '/guide/' + g.slug + '.html');
}
console.log('guides built:', GUIDES.length);
