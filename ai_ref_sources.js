/**
 * ai_ref_sources.js —— AI 助手引荐来源「单一事实源」（SSOT）
 * ----------------------------------------------------------------
 * 背景（2026-11-12 自吃狗粮整改）：周报里「AI 引荐会话 0 条」不是没量，而是判定口径漏计：
 *   旧实现 routes_monitor.js 只用 8 个英文关键词去 REGEXP `ref`/`utm_source`，
 *   AI 助手 App 内打开普遍带 rel=noreferrer → document.referrer 为空 → 空串不匹配 → 恒为 0。
 *
 * 消费方（必须都用这一份，禁止各自内联词表）：
 *   - routes_monitor.js        SQL REGEXP + 会话口径
 *   - routes_product_events.js 埋点落库时把 referrer 反推成 utm_source
 *   - 前端 Vercel 子项目 lib/geo-content.ts 的 REF_AI_* 与本文件同源（跨语言各存一份，按此清单对齐）
 *
 * 口径纪律：
 *   1. referrer/utm 都为空 → kind='unknown'（来源不明），绝不能算成「非 AI 引荐」；
 *   2. baidu.com / google.com 等综合搜索整域不算 AI 来源，AI 搜索入口靠 utm 区分；
 *   3. 计数用 COUNT(DISTINCT sid)（会话），不是 COUNT(*)（事件行数）。
 */
'use strict';

// referrer 域名（命中即 AI 引荐；不含综合搜索整域）
const AI_HOSTS = [
  'chatgpt.com', 'chat.openai.com', 'openai.com', 'perplexity.ai',
  'claude.ai', 'anthropic.com', 'copilot.microsoft.com', 'gemini.google.com',
  'poe.com', 'you.com', 'phind.com', 'doubao.com', 'kimi.com',
  'kimi.moonshot.cn', 'tongyi.com', 'tongyi.aliyun.com',
  'yuanbao.tencent.com', 'metaso.cn', 'chatglm.cn',
];

// URL 参数 utm_source / ref / source / from 的形态（AI 助手分享链接常带这些）
const AI_UTM = [
  'chatgpt', 'openai', 'gpt', 'perplexity', 'claude', 'anthropic',
  'copilot', 'gemini', 'poe', 'doubao', 'kimi', 'tongyi', 'yuanbao',
  'metaso', 'chatglm', 'ai_assistant', 'ai_referral', 'ai_search', 'llm',
];

// 传统搜索（用于分类，不进 AI 引荐）
const SEARCH_HOSTS = [
  'google.com', 'bing.com', 'baidu.com', 'sogou.com', 'so.com',
  'duckduckgo.com', 'yandex.com',
];

// 品牌词（「知乎不放链接」场景的搜索归因：用户搜品牌词 → 搜索结果页进入）
const BRAND_TERMS = ['applink', 'dellai', 'app link'];

// 自有域名（站内跳转不算外部引荐）
const SITE_HOSTS = ['dellai.xyz', 'ai-zodiac-app.vercel.app'];

// MySQL REGEXP 用：域名中的点做转义；不含综合搜索整域，避免把自然搜索误报为 AI 引荐。
const SQL_REGEXP = (function () {
  const hosts = AI_HOSTS.map((h) => h.replace(/\./g, '\\.'));
  return hosts.concat(AI_UTM).join('|');
})();

function hostOf(raw) {
  if (!raw) return '';
  try { return new URL(String(raw)).hostname.toLowerCase(); } catch (e) { return ''; }
}
function inHosts(host, list) {
  return !!host && list.some((d) => host === d || host.endsWith('.' + d));
}
function firstParam(href) {
  try {
    const sp = new URL(String(href)).searchParams;
    for (const k of ['utm_source', 'ref', 'source', 'from']) {
      const v = sp.get(k);
      if (v) return v.toLowerCase().slice(0, 64);
    }
  } catch (e) { /* 畸形 URL 按无参数处理 */ }
  return '';
}

/**
 * 判定一次访问来源。返回：
 *   kind: 'ai' | 'search' | 'internal' | 'other' | 'unknown'
 *   provider: 命中的 AI 助手标识（空串表示未命中）
 *   opaque: referrer 丢失（AI 助手 App 内打开 / noreferrer / 隐私浏览器）——无法排除 AI 来源
 */
function classifyRef(input) {
  const o = input || {};
  const refHost = hostOf(o.referrer || '');
  const utm = String(o.utmSource || firstParam(o.href || '')).toLowerCase().slice(0, 64);

  // 1) 显式 UTM 最可靠：即使 referrer 被丢弃也能判出
  const aiUtm = AI_UTM.find((v) => utm === v || utm.includes(v));
  if (aiUtm) return { kind: 'ai', provider: aiUtm, opaque: false, matched_by: 'utm' };

  // 2) referrer 命中 AI 助手域名
  if (inHosts(refHost, AI_HOSTS)) {
    return {
      kind: 'ai',
      provider: AI_HOSTS.find((d) => refHost === d || refHost.endsWith('.' + d)) || 'ai',
      opaque: false, matched_by: 'referrer',
    };
  }

  // 3) 自有域名不算外部引荐
  if (inHosts(refHost, SITE_HOSTS)) return { kind: 'internal', provider: '', opaque: false, matched_by: 'referrer' };

  // 4) 传统搜索
  if (inHosts(refHost, SEARCH_HOSTS)) return { kind: 'search', provider: refHost, opaque: false, matched_by: 'referrer' };

  // 5) referrer 为空 ≠ 不是 AI 引荐，单列 unknown 让报表能统计「来源不明」
  if (!refHost) return { kind: 'unknown', provider: '', opaque: true, matched_by: 'none' };

  return { kind: 'other', provider: '', opaque: false, matched_by: 'referrer' };
}

/**
 * 品牌词搜索归因：referrer 是传统搜索引擎且查询词含品牌词 → 'brand_search'。
 * 知乎回答不放外链，用户只能搜品牌词过来；这一路不算 AI 引荐，也不混进「直接访问」。
 * 搜索引擎常裁剪 query（HTTPS / 隐私模式），命中不到时返回空串，不造假。
 */
function brandFromRef(ref) {
  const host = hostOf(ref);
  if (!inHosts(host, SEARCH_HOSTS)) return '';
  let q = '';
  try {
    const u = new URL(String(ref));
    for (const k of ['wd', 'q', 'query', 'keyword', 'word']) {
      const v = u.searchParams.get(k);
      if (v) { q = v.toLowerCase(); break; }
    }
  } catch (e) { /* 畸形 URL 按无查询词处理 */ }
  if (!q) return '';
  return BRAND_TERMS.some((t) => q.includes(t)) ? 'brand_search' : '';
}

/** 埋点落库用：把 referrer 反推成可计量的 utm_source。无法判定返回空串（不造假）。 */
function aiUtmFromRef(ref) {
  const c = classifyRef({ referrer: ref });
  if (c.kind === 'ai') return 'ai:' + c.provider;
  return brandFromRef(ref);
}

module.exports = {
  AI_HOSTS, AI_UTM, SEARCH_HOSTS, SITE_HOSTS, BRAND_TERMS, SQL_REGEXP,
  classifyRef, aiUtmFromRef, brandFromRef, hostOf,
};
