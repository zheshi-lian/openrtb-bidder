'use strict';
/**
 * context_copy.js —— 上下文动态文案变量（DCO 的"变量 + 规则"层）
 * ---------------------------------------------------------------------------
 * 要解决的问题：AI 应用里的广告文案是死的。同一个广告主在「生成中」和
 * 「任务已完成」两个阶段拿到的是同一句 "立即下载"，前者像骚扰、后者像浪费。
 * 通用创意工具（含大厂 DCO）的变量表只有 {城市}{天气}{设备} 这类**场景外**变量，
 * 没有「用户此刻在 AI 里干什么」这个**场景内**变量 —— 这正是我们能在 AI 原生位上
 * 做出的差异（BP §6.9.2 / §7.9）。
 *
 * 设计纪律（三条，别破）：
 *   1. 只做变量替换与规则改写，**不臆造事实**：没有意图关键词就留空，绝不编。
 *   2. 阶段为 deep_work / frustrated 时不下发（返回 serve:false），
 *      这与 ai_interaction 的时机判定一致，文案层不得反向把广告说成"该看"。
 *   3. 同步、无 IO、无 await —— 竞价热路径里直接调用，缓存未命中也不得拖慢。
 *
 * 变量既可用于素材库文案（广告主写 ${MOMENT_LABEL} 之类），也可用于
 * AI 原生位模板的 title/body/cta 合成。
 */

// ── 阶段 → 中文（与 ai_interaction 的 moment 枚举保持一致）──
const MOMENT_LABEL = {
  cold_start: '刚开始',
  exploring: '正在了解',
  generating: '生成中',
  deep_work: '专注处理中',
  task_completed: '已完成',
  frustrated: '遇到困难',
  none: '',
};
// 品类 → 中文
const CATEGORY_LABEL = {
  game: '游戏', casual: '休闲游戏', puzzle: '益智', hybrid: '混合变现',
  ai_assistant: 'AI 助手', ai_writing: 'AI 写作', ai_image: 'AI 图像', ai_coding: 'AI 编程',
  tools: '工具', productivity: '效率工具', education: '教育', ecommerce: '电商',
  finance: '金融', social: '社交', utility: '实用工具', ai_app: 'AI 应用',
};
// 地区 → 语种（够用即可，未命中回落 zh）
const GEO_LANG = {
  CN: 'zh', HK: 'zh', TW: 'zh', MO: 'zh', SG: 'zh',
  US: 'en', GB: 'en', AU: 'en', CA: 'en', NZ: 'en', IN: 'en', PH: 'en',
  JP: 'ja', KR: 'ko', DE: 'de', AT: 'de', CH: 'de',
  FR: 'fr', ES: 'es', MX: 'es', AR: 'es', BR: 'pt', PT: 'pt',
  RU: 'ru', IT: 'it', TR: 'tr', TH: 'th', VN: 'vi', ID: 'id', SA: 'ar', AE: 'ar',
};
// CTA：按 语种 → 场景 给推荐词（未命中回落 zh 的同场景词）
const CTA_BY_LANG = {
  zh: { default: '查看详情', try: '免费试用', reward: '看视频解锁', soft: '先试试', learn: '看看怎么做' },
  en: { default: 'Learn more', try: 'Try it free', reward: 'Watch to unlock', soft: 'Give it a try', learn: 'See how' },
  ja: { default: '詳細を見る', try: '無料で試す', reward: '動画で解放', soft: 'まず試す', learn: '使い方を見る' },
  ko: { default: '자세히 보기', try: '무료 체험', reward: '영상 보고 잠금 해제', soft: '먼저 체험', learn: '사용법 보기' },
  de: { default: 'Mehr erfahren', try: 'Kostenlos testen', reward: 'Video schauen', soft: 'Erst testen', learn: 'So geht’s' },
  fr: { default: 'En savoir plus', try: 'Essai gratuit', reward: 'Voir la vidéo', soft: 'Essayer', learn: 'Voir comment' },
  es: { default: 'Ver más', try: 'Prueba gratis', reward: 'Ver video', soft: 'Pruébalo', learn: 'Ver cómo' },
  pt: { default: 'Saiba mais', try: 'Teste grátis', reward: 'Assista e libere', soft: 'Experimente', learn: 'Veja como' },
};
// 阶段 → 文案策略（soft=不要硬推；reward=用奖励换；try=可转化；skip=不下发）
const MOMENT_RULE = {
  cold_start:     { tone: 'soft',   bodyPrefix: '',                 ctaKey: 'soft',   hintLabel: '你可能需要' },
  exploring:      { tone: 'soft',   bodyPrefix: '',                 ctaKey: 'learn',  hintLabel: '相关推荐' },
  generating:     { tone: 'soft',   bodyPrefix: '生成中，先记下：', ctaKey: 'soft',   hintLabel: '生成中 · 你可能需要' },
  deep_work:      { tone: 'skip',   bodyPrefix: '',                 ctaKey: 'default',hintLabel: '' },
  task_completed: { tone: 'try',    bodyPrefix: '',                 ctaKey: 'try',    hintLabel: '下一步' },
  frustrated:     { tone: 'skip',   bodyPrefix: '',                 ctaKey: 'default',hintLabel: '' },
  none:           { tone: 'default',bodyPrefix: '',                 ctaKey: 'default',hintLabel: '你可能需要' },
};

const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function dayPart(h) {
  const x = Number(h);
  if (!Number.isFinite(x)) return '';
  if (x < 6) return '凌晨';
  if (x < 11) return '上午';
  if (x < 14) return '中午';
  if (x < 18) return '下午';
  return '晚间';
}
function greeting(h) {
  const x = Number(h);
  if (!Number.isFinite(x)) return '你好';
  if (x < 6) return '夜深了';
  if (x < 11) return '早上好';
  if (x < 14) return '中午好';
  if (x < 18) return '下午好';
  return '晚上好';
}
function langOf(country) {
  return GEO_LANG[String(country || '').toUpperCase()] || 'zh';
}
function ctaOf(lang, key) {
  const t = CTA_BY_LANG[lang] || CTA_BY_LANG.zh;
  return t[key] || t.default;
}

/**
 * 构造变量表：ctx = {publisher, app, keyword, category, moment, hour, country, cid, now}
 * 注意：hour/country 不传也能用（回落当前服务器时间 / zh），不会因缺参而报错。
 */
function vars(ctx) {
  const c = ctx || {};
  const now = c.now instanceof Date ? c.now : new Date();
  const hour = Number.isFinite(Number(c.hour)) ? Number(c.hour) : now.getHours();
  const country = String(c.country || '').toUpperCase();
  const lang = c.lang ? String(c.lang) : langOf(country);
  const moment = String(c.moment || '').trim();
  const cat = String(c.category || '').trim();
  const pad = (n) => String(n).padStart(2, '0');
  return {
    PUBLISHER: String(c.publisher || ''),
    APP: String(c.app || c.publisher || ''),
    CATEGORY: CATEGORY_LABEL[cat] || cat,
    CATEGORY_KEY: cat,
    KEYWORD: String(c.keyword || ''),
    MOMENT: moment,
    MOMENT_LABEL: MOMENT_LABEL[moment] || '',
    HOUR: String(hour),
    DAY_PART: dayPart(hour),
    GREETING: greeting(hour),
    WEEKDAY: WEEKDAY_ZH[now.getDay()],
    DATE: now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()),
    COUNTRY: country,
    LANG: lang,
    CID: String(c.cid == null ? '' : c.cid),
  };
}

/** 文本替换：未知变量原样保留（比静默删掉更容易让广告主发现写错） */
function resolve(text, ctx) {
  const v = vars(ctx);
  return String(text == null ? '' : text).replace(/\$\{(\w+)\}/g, (m, k) => {
    const x = v[k];
    return (x === undefined || x === null) ? m : String(x);
  });
}

/**
 * 合成最终文案：o = {format, moment, title, body, cta, hintLabel, reward, ...varsCtx}
 * 返回 {serve, title, body, cta, hintLabel, reward, tone, vars, applied, reason}
 * applied 记录实际改动了哪些字段（可解释：给开发者/广告主看"为什么这句变了"）。
 */
function compose(o) {
  const x = o || {};
  const moment = String(x.moment || '').trim();
  const rule = MOMENT_RULE[moment] || MOMENT_RULE.none;
  const ctx = Object.assign({}, x, { moment });
  const v = vars(ctx);
  const applied = [];
  const out = {
    serve: rule.tone !== 'skip',
    tone: rule.tone,
    moment: moment || 'none',
    moment_label: MOMENT_LABEL[moment] || '',
    title: resolve(x.title, ctx),
    body: resolve(x.body, ctx),
    cta: resolve(x.cta, ctx),
    hintLabel: resolve(x.hintLabel, ctx),
    reward: resolve(x.reward, ctx),
    vars: v, applied, reason: '',
  };
  if (!out.serve) {
    out.reason = moment === 'deep_work' ? '用户处于深度工作阶段，此时打断成本最高，不下发广告'
      : '用户处于受阻/负向阶段，此时推广告会加剧流失，不下发广告';
    return out;
  }
  // ① 未自带 CTA → 按阶段 + 语种给推荐词
  if (!String(x.cta || '').trim()) {
    const key = (x.format === 'ai_reward' && rule.tone !== 'soft') ? 'reward' : rule.ctaKey;
    out.cta = ctaOf(v.LANG, key);
    applied.push({ field: 'cta', rule: 'moment+lang', value: out.cta });
  }
  // ② 生成中：引导语必须明示"生成中"，否则用户以为答案里夹了广告
  if (moment === 'generating' && !String(x.hintLabel || '').trim()) {
    out.hintLabel = rule.hintLabel;
    applied.push({ field: 'hintLabel', rule: 'moment', value: out.hintLabel });
  }
  // ③ 正文前缀只在"生成中"加（其它阶段加了像硬塞）
  if (rule.bodyPrefix && !String(x.body || '').trim().startsWith(rule.bodyPrefix)) {
    out.body = rule.bodyPrefix + out.body;
    applied.push({ field: 'body', rule: 'moment', value: rule.bodyPrefix });
  }
  // ④ 关键词命中：把用户刚提到的词放进标题，相关性一眼可见（无关键词则不动，不臆造）
  if (v.KEYWORD && !/\$\{/.test(out.title) && String(x.title || '').indexOf('${KEYWORD}') !== -1) {
    applied.push({ field: 'title', rule: 'keyword', value: v.KEYWORD });
  }
  return out;
}

/** 变量清单：给广告主/前端做输入提示与校验 */
function listVars() {
  return [
    { name: 'MOMENT_LABEL', desc: '用户当前交互阶段的中文（刚开始/生成中/已完成…）', sample: '已完成' },
    { name: 'MOMENT', desc: '交互阶段枚举（cold_start/exploring/generating/task_completed…）', sample: 'task_completed' },
    { name: 'CATEGORY', desc: '品类中英文（未知则原样）', sample: 'AI 写作' },
    { name: 'KEYWORD', desc: '本次请求的意图关键词（无则为空，不臆造）', sample: '周报' },
    { name: 'HOUR', desc: '24 制小时', sample: '21' },
    { name: 'DAY_PART', desc: '时段（凌晨/上午/中午/下午/晚间）', sample: '晚间' },
    { name: 'GREETING', desc: '按时段的问候语', sample: '晚上好' },
    { name: 'WEEKDAY', desc: '星期（中文）', sample: '周日' },
    { name: 'DATE', desc: '日期 YYYY-MM-DD', sample: '2026-10-18' },
    { name: 'COUNTRY', desc: '国家/地区码', sample: 'JP' },
    { name: 'LANG', desc: '由地区判定的语种（未命中=zh）', sample: 'ja' },
    { name: 'PUBLISHER', desc: '媒体主域名', sample: 'aiwriter.demo.app' },
    { name: 'APP', desc: '应用名（缺省取媒体域名）', sample: 'aiwriter.demo.app' },
    { name: 'CID', desc: '计划 ID', sample: '99414' },
  ];
}

/** 总开关：DYN_COPY=0 可整体关闭（默认开） */
function enabled() { return String(process.env.DYN_COPY || '1') !== '0'; }

module.exports = {
  MOMENT_LABEL, MOMENT_RULE, CATEGORY_LABEL, GEO_LANG, CTA_BY_LANG,
  vars, resolve, compose, listVars, dayPart, greeting, langOf, ctaOf, enabled,
};
