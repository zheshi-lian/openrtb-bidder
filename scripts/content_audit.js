/* content_audit.js —— 全网内容审查（2026-11-05 内容审查轮）
 * 第一性原理框架：每一页 = 访客是谁 → 承诺什么 → 证据 → 下一步。
 * 本脚本做机械层：逐页抽取 title/desc/h1/h2/CTA/可见文案统计，
 * 并按「受众错位词表」打标（C端页泄漏引擎术语 / B2B页儿戏化 / 承诺无证据词 / 死亡词）。
 * 人审层（结论与建议）写在 docs/content-audit-2026-11-05.md，脚本只负责穷举与打标。
 * 运行：node scripts/content_audit.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');

// ── 受众错位词表 ──
const B2B_JARGON = ['OpenRTB', 'S2S', 'SSP', 'DSP', 'eCPM′', 'eCPM', 'RTB', 'HMAC', 'bid floor', '底价', 'no-fill', 'no_fill', 'win notice', '归因', '竞价', 'SDK', 'GARM', 'OMID', 'QPS', 'token', '鉴权', 'postback', 'MMP'];
const C_END_WORDS = ['运势', '星座', '塔罗', '签', '命盘', '美图', '星盘'];

// C端体验页（访客=普通用户）
const C_END_PAGES = new Set([
  'free-tools.html', 'app-report.html',
  'tool/astrology.html', 'tool/tarot.html', 'tool/ziwei.html', 'tool/star-cal.html',
  'tool/image-tool.html', 'tool/writing-assistant.html', 'tool/astro/index.html',
  'guide/ai-tarot.html', 'guide/ai-astrology.html', 'guide/ai-ziwei.html', 'guide/ai-natal-chart.html',
]);
// 工具页允许出现的「必要引擎词」（解锁机制说明）
const C_END_ALLOWED = ['SDK', '归因', '竞价']; // 免费解锁说明里允许的词

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ');
}

function attrAll(html, tag, attr) {
  const out = [];
  const re = new RegExp('<' + tag + '[^>]*\\b' + attr + '="([^"]*)"', 'gi');
  let m; while ((m = re.exec(html))) out.push(m[1]);
  return out;
}

function auditFile(rel) {
  const abs = path.join(PUB, rel);
  const html = fs.readFileSync(abs, 'utf8');
  const title = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || '';
  const desc = (html.match(/<meta name="description" content="([^"]*)"/i) || [])[1] || '';
  const h1 = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1] || '';
  const h2s = [];
  let hm; const h2re = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
  while ((hm = h2re.exec(html))) h2s.push(stripTags(hm[1]).trim().slice(0, 40));
  const h1t = stripTags(h1).trim();
  const text = stripTags(html);
  const ctaLinks = attrAll(html, 'a', 'href').filter(h => !/^#|javascript:|^mailto:|^\/api|^\/ssp/.test(h) && h.length > 1);
  const btns = [...attrAll(html, 'button', 'class'), ...attrAll(html, 'a', 'class')].filter(c => /btn|cta|button/i.test(c)).length;
  const noindex = /noindex/i.test(html);
  const hasNav = /applink-nav|nav\.js/.test(html);
  const hasFooter = /applink-footer|footer\.js/.test(html);
  const canonical = (html.match(/rel="canonical" href="([^"]*)"/i) || [])[1] || '';

  const flags = [];
  // 受众错位：C端页出现 B2B 术语（扣除允许词）
  const isCEnd = C_END_PAGES.has(rel.replace(/\\/g, '/'));
  if (isCEnd) {
    for (const j of B2B_JARGON) {
      if (C_END_ALLOWED.includes(j)) continue;
      if (text.includes(j)) flags.push('C端页术语:' + j);
    }
  }
  // 死亡词（承诺缺失/留白词）
  for (const w of ['敬请期待', '即将上线', ' Coming soon', 'coming soon', '暂未开放', '规划中']) {
    if (text.includes(w)) flags.push('死亡词:' + w.trim());
  }
  // 竞品直呼（对外文案纪律：讲所得不讲引擎；对比竞品要含蓄）
  for (const w of ['AppLovin', 'TopOn', 'TradPlus', 'AdMob', 'Pangle', 'Mintegral']) {
    if (isCEnd && text.includes(w)) flags.push('C端提竞品:' + w);
  }
  // 无 h1 / 无 CTA
  if (!h1t && !noindex) flags.push('无H1');
  if (!noindex && btns === 0 && ctaLinks.length < 2 && !rel.startsWith('tool/astro/')) flags.push('疑似无CTA');
  // title 与 h1 完全无关（粗查）
  if (h1t && title && !title.slice(0, 12).split('').some(ch => h1t.includes(ch)) && !noindex) flags.push('title与H1错位?');
  // 可见文案量
  const words = text.length;

  return { rel: rel.replace(/\\/g, '/'), title: title.trim().slice(0, 60), desc: desc.trim().slice(0, 80), h1: h1t.slice(0, 40), h2s, flags, words, ctaLinks: ctaLinks.length, btns, noindex, hasNav, hasFooter, canonical: !!canonical };
}

function walk(dir, base) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    const rel = base ? base + '/' + e.name : e.name;
    if (e.isDirectory()) {
      if (e.name === 'node_modules' || e.name.startsWith('_')) continue;
      out.push(...walk(abs, rel));
    } else if (e.name.endsWith('.html') && !e.name.includes('改前备份') && !e.name.includes('backup')) {
      out.push(rel);
    }
  }
  return out;
}

const files = walk(PUB, '').filter(f => !f.startsWith('_'));
const results = files.map(auditFile).filter(Boolean);
const flagged = results.filter(r => r.flags.length);

// 汇总输出
console.log('=== 全网内容审查 ' + new Date().toISOString().slice(0, 10) + ' ===');
console.log('扫描页面:', results.length, '（noindex:', results.filter(r => r.noindex).length, '）');
console.log('\n── 带标记页面（' + flagged.length + '）──');
for (const r of flagged) {
  console.log('\n[' + r.rel + '] h1=' + (r.h1 || '∅') + ' 字数=' + r.words);
  for (const f of r.flags) console.log('   ⚠ ' + f);
}
// B2B 平台页标题一览（人审用）
console.log('\n── 平台页 title/h1 一览 ──');
for (const r of results) {
  if (r.noindex) continue;
  const isC = C_END_PAGES.has(r.rel);
  if (!isC) console.log(r.rel + ' | ' + r.title + ' | h1=' + (r.h1 || '∅') + ' | cta=' + r.ctaLinks + ' btn=' + r.btns);
}
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'content-audit-raw-2026-11-05.json'), JSON.stringify(results, null, 1));
console.log('\nraw json -> docs/content-audit-raw-2026-11-05.json');
