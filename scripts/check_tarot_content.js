/* 塔罗内容质检：结构完整、篇幅达标、跨页不重复、内链目标存在。
 * build_tarot_guides.js 在写出前调用（不达标不出页面）；也可单独运行：
 *   node scripts/check_tarot_content.js      退出码 0 = 通过，1 = 有问题（逐条列出）
 * 2026-12-20 按首批样板（愚人 / 死神 / 三牌阵）的实际篇幅定线。
 * 门槛是「做深」的底线：低于它就退回到 v1 基础版的厚度。放宽之前先想清楚为什么。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const BASE = require('./tarot/base');

const DATA = path.join(__dirname, 'tarot');
const MIN_CARD = {
  keywords: 5, description: [60, 160], summary: 90, imageryParas: 3, imageryCjk: 350,
  updownParas: 2, updownCjk: 180, domainCell: 35, positions: 6, positionCell: 25,
  combos: 5, comboText: 25, myths: 3, mythFact: 40, questions: 3, faq: 5, faqAnswer: 50, totalCjk: 2200,
};
const MIN_SPREAD = {
  description: [60, 170], facts: 3, summaryParas: 2, summaryCjk: 150, positions: 3, positionCjk: 60,
  steps: 4, stepCjk: 40, story: 4, storyCjk: 60, exampleCards: 3, exampleReading: 40, exampleStory: 50,
  exampleAdvice: 40, variations: 4, misuses: 3, faq: 4, faqAnswer: 50, totalCjk: 1800,
};
const DOMAIN_KEYS = ['love', 'career', 'money', 'health', 'spirit'];
const POSITION_KEYS = ['past', 'present', 'future', 'obstacle', 'advice', 'outcome'];
// 不算正文的字段（标识符、日期、被引用的牌名）
const NON_TEXT = new Set(['slug', 'en', 'updated', 'with', 'card', 'pos', 'reversed']);
const BANNED = ['作为AI', '作为人工智能', '语言模型', 'TODO', '待补充', '占位', '综上所述', '总而言之'];

const cjk = (s) => (String(s || '').match(/[\u4e00-\u9fff]/g) || []).length;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// 取出对象里所有正文字符串
function texts(v, key, out = []) {
  if (typeof v === 'string') { if (!NON_TEXT.has(key)) out.push(v); }
  else if (Array.isArray(v)) v.forEach(x => texts(x, key, out));
  else if (isObj(v)) Object.keys(v).forEach(k => texts(v[k], k, out));
  return out;
}
const sentences = (list) => list.flatMap(s => String(s).split(/[。！？；\n]/).map(x => x.trim()).filter(x => x.length >= 14));
const inRange = (s, [lo, hi]) => s.length >= lo && s.length <= hi;

function checkCard(d, bySlug, byName, problems) {
  const where = `card ${d.slug || '(no slug)'}`;
  const base = bySlug[d.slug];
  if (!base) { problems.push(`${where}: slug 不在 22 张牌里`); return; }
  if (d.name && d.name !== base.name) problems.push(`${where}: name「${d.name}」与牌库「${base.name}」不一致`);
  const need = (cond, msg) => { if (!cond) problems.push(`${where}: ${msg}`); };

  need(/^\d{4}-\d{2}-\d{2}$/.test(d.updated || ''), 'updated 缺失或不是 YYYY-MM-DD');
  need((d.keywordsUp || []).length >= MIN_CARD.keywords, `keywordsUp 少于 ${MIN_CARD.keywords} 个`);
  need((d.keywordsRe || []).length >= MIN_CARD.keywords, `keywordsRe 少于 ${MIN_CARD.keywords} 个`);
  need(inRange(d.description || '', MIN_CARD.description), `description 长度应在 ${MIN_CARD.description.join('–')} 字之间`);
  need(cjk(d.summary) >= MIN_CARD.summary, `summary 不足 ${MIN_CARD.summary} 汉字`);
  need(String(d.summary || '').includes(base.name), 'summary 没有出现本牌名称');
  need((d.imagery || []).length >= MIN_CARD.imageryParas, `imagery 少于 ${MIN_CARD.imageryParas} 段`);
  need(cjk((d.imagery || []).join('')) >= MIN_CARD.imageryCjk, `imagery 不足 ${MIN_CARD.imageryCjk} 汉字`);
  for (const k of ['upright', 'reversed']) {
    need((d[k] || []).length >= MIN_CARD.updownParas, `${k} 少于 ${MIN_CARD.updownParas} 段`);
    need(cjk((d[k] || []).join('')) >= MIN_CARD.updownCjk, `${k} 不足 ${MIN_CARD.updownCjk} 汉字`);
  }
  for (const k of DOMAIN_KEYS) {
    const cell = (d.domains || {})[k] || {};
    need(cjk(cell.up) >= MIN_CARD.domainCell, `domains.${k}.up 不足 ${MIN_CARD.domainCell} 汉字`);
    need(cjk(cell.re) >= MIN_CARD.domainCell, `domains.${k}.re 不足 ${MIN_CARD.domainCell} 汉字`);
  }
  need(Object.keys(d.positions || {}).length >= MIN_CARD.positions, `positions 少于 ${MIN_CARD.positions} 个位置`);
  for (const k of POSITION_KEYS) need(cjk((d.positions || {})[k]) >= MIN_CARD.positionCell, `positions.${k} 不足 ${MIN_CARD.positionCell} 汉字`);
  const combos = d.combos || [];
  need(combos.length >= MIN_CARD.combos, `combos 少于 ${MIN_CARD.combos} 组`);
  const seen = new Set();
  combos.forEach(x => {
    if (!byName[x.with]) problems.push(`${where}: combos 引用了不存在的牌「${x.with}」`);
    if (x.with === base.name) problems.push(`${where}: combos 不应引用自己`);
    if (seen.has(x.with)) problems.push(`${where}: combos 重复引用「${x.with}」`);
    seen.add(x.with);
    need(cjk(x.text) >= MIN_CARD.comboText, `combos「${x.with}」解读不足 ${MIN_CARD.comboText} 汉字`);
  });
  need((d.myths || []).length >= MIN_CARD.myths, `myths 少于 ${MIN_CARD.myths} 条`);
  (d.myths || []).forEach(m => need(cjk(m.fact) >= MIN_CARD.mythFact, 'myths 有一条 fact 太短'));
  need((d.questions || []).length >= MIN_CARD.questions, `questions 少于 ${MIN_CARD.questions} 条`);
  const faqs = d.faq || [];
  need(faqs.length >= MIN_CARD.faq, `faq 少于 ${MIN_CARD.faq} 条`);
  faqs.forEach(f => need(cjk(f.a) >= MIN_CARD.faqAnswer, `faq「${String(f.q).slice(0, 16)}」答案不足 ${MIN_CARD.faqAnswer} 汉字`));
  need(new Set(faqs.map(f => f.q)).size === faqs.length, 'faq 问题有重复');
  // 搜索量最大的两类问法「X正位代表什么」「X逆位是什么意思」必须有问有答，且正位在前
  const qUp = faqs.findIndex(f => /正位/.test(f.q || '')), qRe = faqs.findIndex(f => /逆位/.test(f.q || ''));
  need(qUp >= 0 && qRe > qUp, 'faq 必须各有一条「正位」「逆位」的问题，且正位在前');

  const body = texts(d, '');
  need(cjk(body.join('')) >= MIN_CARD.totalCjk, `正文合计不足 ${MIN_CARD.totalCjk} 汉字（现 ${cjk(body.join(''))}）`);
  BANNED.forEach(w => { if (body.some(t => t.includes(w))) problems.push(`${where}: 出现禁用词「${w}」`); });
  const inPage = new Map();
  sentences(body).forEach(s => inPage.set(s, (inPage.get(s) || 0) + 1));
  [...inPage].filter(([, n]) => n > 1).forEach(([s]) => problems.push(`${where}: 页内重复句「${s.slice(0, 24)}…」`));
}

function checkSpread(s, byName, problems) {
  const where = `spread ${s.slug || '(no slug)'}`;
  const need = (cond, msg) => { if (!cond) problems.push(`${where}: ${msg}`); };
  need(/^\d{4}-\d{2}-\d{2}$/.test(s.updated || ''), 'updated 缺失或不是 YYYY-MM-DD');
  need(inRange(s.description || '', MIN_SPREAD.description), `description 长度应在 ${MIN_SPREAD.description.join('–')} 字之间`);
  need((s.facts || []).length >= MIN_SPREAD.facts, `facts 少于 ${MIN_SPREAD.facts} 条`);
  need((s.summary || []).length >= MIN_SPREAD.summaryParas, `summary 少于 ${MIN_SPREAD.summaryParas} 段`);
  need(cjk((s.summary || []).join('')) >= MIN_SPREAD.summaryCjk, `summary 不足 ${MIN_SPREAD.summaryCjk} 汉字`);
  need((s.positions || []).length >= MIN_SPREAD.positions, `positions 少于 ${MIN_SPREAD.positions} 个`);
  (s.positions || []).forEach(p => need(cjk(p.meaning) >= MIN_SPREAD.positionCjk && p.name && p.asks, `位置「${p.name || '?'}」字段不全或 meaning 太短`));
  need((s.steps || []).length >= MIN_SPREAD.steps, `steps 少于 ${MIN_SPREAD.steps} 步`);
  (s.steps || []).forEach(t => need(cjk(t) >= MIN_SPREAD.stepCjk, 'steps 有一步太短'));
  need((s.story || []).length >= MIN_SPREAD.story, `story 少于 ${MIN_SPREAD.story} 条`);
  (s.story || []).forEach(b => need(b.title && cjk(b.text) >= MIN_SPREAD.storyCjk, `story「${b.title || '?'}」太短`));
  const ex = s.example || {};
  need(ex.question && (ex.cards || []).length >= MIN_SPREAD.exampleCards, 'example 缺问题或少于 3 张牌');
  (ex.cards || []).forEach(x => {
    if (!byName[x.card]) problems.push(`${where}: 示例引用了不存在的牌「${x.card}」`);
    need(x.pos && typeof x.reversed === 'boolean' && cjk(x.reading) >= MIN_SPREAD.exampleReading, `示例「${x.pos || '?'}」字段不全或 reading 太短`);
  });
  need(cjk(ex.story) >= MIN_SPREAD.exampleStory, 'example.story 太短');
  need(cjk(ex.advice) >= MIN_SPREAD.exampleAdvice, 'example.advice 太短');
  const vars = s.variations || [];
  need(vars.length >= MIN_SPREAD.variations, `variations 少于 ${MIN_SPREAD.variations} 种`);
  vars.forEach(v => need(v.name && v.positions && v.goodFor, 'variations 有字段缺失'));
  need((s.misuses || []).length >= MIN_SPREAD.misuses, `misuses 少于 ${MIN_SPREAD.misuses} 条`);
  const faqs = s.faq || [];
  need(faqs.length >= MIN_SPREAD.faq, `faq 少于 ${MIN_SPREAD.faq} 条`);
  faqs.forEach(f => need(cjk(f.a) >= MIN_SPREAD.faqAnswer, `faq「${String(f.q).slice(0, 16)}」答案太短`));
  need(new Set(faqs.map(f => f.q)).size === faqs.length, 'faq 问题有重复');

  const body = texts(s, '');
  need(cjk(body.join('')) >= MIN_SPREAD.totalCjk, `正文合计不足 ${MIN_SPREAD.totalCjk} 汉字（现 ${cjk(body.join(''))}）`);
  BANNED.forEach(w => { if (body.some(t => t.includes(w))) problems.push(`${where}: 出现禁用词「${w}」`); });
}

/* ctx = { CARDS, deep, spreads } → 问题清单（空数组 = 通过） */
function check(ctx) {
  const problems = [];
  const bySlug = Object.fromEntries(ctx.CARDS.map(c => [c.slug, c]));
  const byName = Object.fromEntries(ctx.CARDS.map(c => [c.name, c]));
  const slugs = new Set();
  (ctx.deep || []).forEach(d => {
    if (slugs.has(d.slug)) problems.push(`card ${d.slug}: 数据重复`);
    slugs.add(d.slug);
    checkCard(d, bySlug, byName, problems);
  });
  const spreadSlugs = new Set();
  (ctx.spreads || []).forEach(s => {
    if (spreadSlugs.has(s.slug)) problems.push(`spread ${s.slug}: 数据重复`);
    spreadSlugs.add(s.slug);
    checkSpread(s, byName, problems);
  });
  // 跨页重复：同一句话（≥14 字）出现在两个及以上页面 = 模板句，不是这张牌 / 这个牌阵独有的内容
  const owners = new Map();
  const pages = [...(ctx.deep || []).map(d => ({ id: 'card ' + d.slug, body: texts(d, '') })), ...(ctx.spreads || []).map(s => ({ id: 'spread ' + s.slug, body: texts(s, '') }))];
  pages.forEach(p => new Set(sentences(p.body)).forEach(s => owners.set(s, (owners.get(s) || []).concat(p.id))));
  [...owners].filter(([, ids]) => ids.length > 1).forEach(([s, ids]) => problems.push(`跨页重复句「${s.slice(0, 24)}…」: ${ids.join(' / ')}`));
  return problems;
}

/* 各页正文汉字数（给汇报用） */
function stats(ctx) {
  const one = (d) => ({ slug: d.slug, cjk: cjk(texts(d, '').join('')) });
  return { cards: (ctx.deep || []).map(one), spreads: (ctx.spreads || []).map(one) };
}

module.exports = { check, stats, cjk };

if (require.main === module) {
  const read = (sub) => {
    const dir = path.join(DATA, sub);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
  };
  const ctx = { CARDS: BASE, deep: read('cards'), spreads: read('spreads') };
  const problems = check(ctx);
  const st = stats(ctx);
  st.cards.forEach(c => console.log(`card  ${String(c.cjk).padStart(5)} 汉字  ${c.slug}`));
  st.spreads.forEach(c => console.log(`spread ${String(c.cjk).padStart(4)} 汉字  ${c.slug}`));
  if (problems.length) { console.log(`\nFAIL ${problems.length} problem(s):`); problems.forEach(p => console.log('  - ' + p)); process.exit(1); }
  console.log(`\nOK  ${st.cards.length} card(s), ${st.spreads.length} spread(s)`);
}
