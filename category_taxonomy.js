/**
 * category_taxonomy.js —— 品类枚举唯一事实源（2026-10-27）
 * ---------------------------------------------------------------------------
 * 背景：品类是双边市场的成交开关——计划侧 app_category 与媒体侧 cat 对不上，
 * 竞价内核直接 cat_mismatch_skip（nbr=2）。此前枚举散落在：
 *   · public/campaigns.html 的下拉框（Web 10 类 + App 11 类）
 *   · routes_agent.js 的 7 项 CATS（更少，且默认 tools）
 *   · bid_kernel.js 的 IAB 映射（只认一级 IAB，子类与前端提示不一致）
 * 三处漂移会让"页面能选、Agent 建不出、标准 IAB 流量匹配不上"同时发生。
 *
 * 本模块只做纯函数：不连库、不读环境变量，可被路由/内核/校验脚本共同 require。
 * 注意：新增品类时只改这里 + campaigns.html 的 <select>（页脚提示与 IAB 对照同步）。
 */
'use strict';

// 与 public/campaigns.html 下拉框一一对应（顺序即展示顺序）
// ai_* 四类（2026-11-01）：AI 应用单独建类目，不再并入通用 tools（此前落 tools 是评分最低档，
// 孵化器客户进来会被误伤）。图谱邻接见 server.js CATEGORY_GRAPH。
const WEB_CATEGORIES = [
  'tools', 'ai_assistant', 'ai_writing', 'ai_image', 'ai_coding',
  'astrology', 'entertainment', 'lifestyle', 'education',
  'news', 'health', 'finance', 'ecommerce', 'virtual_goods',
];
const APP_CATEGORIES = [
  'game', 'puzzle', 'casual', 'social', 'photo_video', 'productivity',
  'music', 'sports', 'travel', 'auto', 'real_estate',
];
const ALL_CATEGORIES = ['all'].concat(WEB_CATEGORIES, APP_CATEGORIES);

const LABELS = {
  all: '不限（所有品类）',
  tools: '工具', ai_assistant: 'AI 助手 / 对话', ai_writing: 'AI 写作', ai_image: 'AI 图像 / 视频', ai_coding: 'AI 编程',
  astrology: '星座 / 命理', entertainment: '娱乐', lifestyle: '生活方式',
  education: '教育', news: '资讯', health: '健康', finance: '金融', ecommerce: '电商',
  virtual_goods: '虚拟商品', game: '游戏（泛）', puzzle: '益智', casual: '休闲',
  social: '社交', photo_video: '拍摄 / 剪辑', productivity: '效率', music: '音乐',
  sports: '体育', travel: '旅行', auto: '汽车', real_estate: '房产',
};

// 历史枚举 / 商店品类 → 平台内部品类。存量数据与外部接入仍可能带旧值。
const ALIASES = {
  puzzle_game: 'puzzle',
  casual_game: 'casual',
  hybrid_game: 'game',
  photography: 'photo_video',
  photo: 'photo_video',
  video: 'photo_video',
  shopping: 'ecommerce',
  business: 'productivity',
  utilities: 'tools',
  weather: 'news',
  food: 'lifestyle',
  medical: 'health',
};

// 广告主页面提示的 IAB 2.x 对照（campaigns.html CAT_IAB_HINT 同源）。
const IAB_HINT = {
  tools: 'IAB19', productivity: 'IAB19', education: 'IAB5 / IAB4 / IAB15',
  entertainment: 'IAB1', lifestyle: 'IAB6 / IAB8 / IAB10 / IAB18', news: 'IAB12 / IAB11',
  health: 'IAB7', finance: 'IAB13', ecommerce: 'IAB22', virtual_goods: 'IAB22-9',
  game: 'IAB9-18', puzzle: 'IAB9-18', casual: 'IAB9-18', social: 'IAB14',
  music: 'IAB1-4', sports: 'IAB17', travel: 'IAB20', auto: 'IAB2',
  real_estate: 'IAB21', astrology: 'IAB9 / IAB19', photo_video: 'IAB19-8',
  ai_assistant: 'IAB19', ai_writing: 'IAB19', ai_image: 'IAB19-8 / IAB19', ai_coding: 'IAB19',
};

// IAB 一级类 → 内部品类（标准 OpenRTB 媒体最常上报的形态）
const IAB_BASE = {
  iab1: ['entertainment', 'music'],       // Arts & Entertainment
  iab2: ['auto'],                          // Automotive
  iab3: ['productivity'],                  // Business
  iab4: ['education'],                     // Careers
  iab5: ['education'],                     // Education
  iab6: ['lifestyle'],                     // Family & Parenting
  iab7: ['health'],                        // Health & Fitness
  iab8: ['lifestyle'],                     // Food & Drink
  iab9: ['entertainment', 'lifestyle'],    // Hobbies & Interests
  iab10: ['lifestyle'],                    // Home & Garden
  iab11: ['news'],                         // Law/Gov't/Politics
  iab12: ['news'],                         // News
  iab13: ['finance'],                      // Personal Finance
  iab14: ['news', 'lifestyle'],            // Society
  iab15: ['education'],                    // Science
  iab16: ['lifestyle'],                    // Pets
  iab17: ['sports'],                       // Sports
  iab18: ['lifestyle'],                    // Style & Fashion
  iab19: ['tools', 'productivity'],        // Technology & Computing
  iab20: ['travel'],                       // Travel
  iab21: ['real_estate'],                  // Real Estate
  iab22: ['ecommerce'],                    // Shopping
  iab23: ['lifestyle'],                    // Religion & Spirituality
};

// IAB 二级类覆盖：与 campaigns.html 的 CAT_IAB_HINT 对齐。
// 子类在保留一级类兜底的同时，追加页面承诺的那个内部品类——只加不减，避免
// 存量"娱乐/工具/电商"计划因为映射变化突然不参拍。
const IAB_SUB = {
  'iab9-18': 'game',          // Video Gaming
  'iab19-8': 'photo_video',   // Photo / Video (拍摄 / 剪辑)
  'iab22-9': 'virtual_goods', // Virtual Goods
};

const SET = new Set(ALL_CATEGORIES);

/** 归一化单个品类；未知返回 ''。空值返回 ''。 */
function normalizeCat(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (!s) return '';
  const mapped = ALIASES[s] || s;
  return SET.has(mapped) ? mapped : '';
}

/** 归一化逗号分隔的多品类；保留顺序去重。返回 { ok, cats, invalid }。 */
function normalizeCatList(v) {
  const raw = String(v == null ? '' : v).split(',').map(s => s.trim()).filter(Boolean);
  const cats = [], invalid = [];
  for (const item of raw) {
    const c = normalizeCat(item);
    if (!c) { invalid.push(item); continue; }
    if (cats.indexOf(c) < 0) cats.push(c);
  }
  return { ok: invalid.length === 0 && cats.length > 0, cats, invalid };
}

/** 是否平台已知品类（含 'all'）。 */
function isKnownCat(v) { return !!normalizeCat(v); }

/** 'all' 是通配，不算媒体可申报的具体品类。 */
function isDeclarableCat(v) { const c = normalizeCat(v); return !!c && c !== 'all'; }

/** 展示名（未知值原样返回，便于排障）。 */
function labelOf(v) { const c = normalizeCat(v); return LABELS[c] || String(v == null ? '' : v); }

/**
 * IAB 枚举 → 内部品类数组。
 *   'IAB19-8' → ['photo_video', 'tools', 'productivity']
 *   'iab9'    → ['entertainment', 'lifestyle']
 * 子类先给承诺品类，再补一级类兜底；未知返回 []。
 */
function iabToCats(code) {
  const s = String(code == null ? '' : code).trim().toLowerCase();
  const m = /^iab(\d+)(?:-(\d+))?$/.exec(s);
  if (!m) return [];
  const out = [];
  const sub = m[2] ? IAB_SUB['iab' + m[1] + '-' + m[2]] : '';
  if (sub) out.push(sub);
  for (const c of (IAB_BASE['iab' + m[1]] || [])) if (out.indexOf(c) < 0) out.push(c);
  return out;
}

/** 生成给 LLM / 错误提示的枚举串。 */
function enumText(opts) {
  const list = (opts && opts.includeAll === false)
    ? WEB_CATEGORIES.concat(APP_CATEGORIES) : ALL_CATEGORIES;
  return list.join('|');
}

module.exports = {
  WEB_CATEGORIES, APP_CATEGORIES, ALL_CATEGORIES, LABELS, ALIASES,
  IAB_HINT, IAB_BASE, IAB_SUB,
  normalizeCat, normalizeCatList, isKnownCat, isDeclarableCat, labelOf, iabToCats, enumText,
};
