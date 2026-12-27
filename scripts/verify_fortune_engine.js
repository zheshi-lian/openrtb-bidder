#!/usr/bin/env node
/* verify_fortune_engine.js —— 每日运势引擎（public/fortune_daily.js）行为验证 + 生成页面的接线检查
 *
 * 为什么要有它（2026-12-27）：免费产品合并成「每日运势」后，仪式里的三牌阵是塔罗唯一的抽牌入口。
 * 牌库从 22 张扩到 78 张、翻开的牌要链到牌义页、星座要记住、顶栏依赖 sitemap.js——这些都是行为，
 * 语法检查查不出来。本脚本用真实的引擎文件 + 真实的页面 body 在 vm 沙箱里跑一遍，逐条断言。
 *
 * 不依赖第三方 DOM 库：内置一个只认 id / class / [attr] 选择器的最小 DOM，够引擎用。
 *
 * 运行：node scripts/verify_fortune_engine.js        全部通过退出码 0，否则 1
 */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const PUB = path.join(ROOT, 'public');
const ENGINE_PATH = path.join(PUB, 'fortune_daily.js');
const ENGINE = fs.readFileSync(ENGINE_PATH, 'utf8');
const BASE = require('./tarot/base');                       // 22 张大阿卡纳的 slug 真源
const DECK_JSON = JSON.parse(fs.readFileSync(path.join(__dirname, 'tarot', 'deck.json'), 'utf8'));
const MAJOR_SLUGS = new Set(BASE.map(c => c.slug));

const checks = [];
function check(name, cond, detail) { checks.push([name, !!cond, cond ? '' : String(detail === undefined ? '' : detail)]); }

// ── 最小 DOM：只实现引擎用到的部分 ─────────────────────────────────────────
const VOID = new Set(['br', 'img', 'input', 'meta', 'link', 'hr', 'area', 'base', 'col', 'embed', 'source', 'track', 'wbr']);
const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const textOf = (html) => decode(String(html).replace(/<[^>]+>/g, ''));

function parseFragment(html, parent) {
  const stack = [parent];
  const re = /<\/?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g;
  let m;
  while ((m = re.exec(html))) {
    const full = m[0], tag = m[1].toLowerCase();
    if (full.startsWith('</')) {
      // 记下每个解析出来的元素自己的内容，textContent / innerHTML 才读得到
      if (stack.length > 1) {
        const el = stack.pop();
        el._html = html.slice(el._start, m.index);
        el._text = textOf(el._html);
        delete el._start;
      }
      continue;
    }
    const attrs = {};
    const ar = /([a-zA-Z_:-]+)(?:\s*=\s*"([^"]*)")?/g;
    let a;
    while ((a = ar.exec(m[2]))) attrs[a[1]] = a[2] === undefined ? '' : a[2];
    const el = new El(tag, attrs);
    el.parentNode = stack[stack.length - 1];
    el.parentNode.children.push(el);
    if (VOID.has(tag) || full.endsWith('/>')) continue;
    el._start = re.lastIndex;
    stack.push(el);
  }
}

class El {
  constructor(tag, attrs) {
    this.tagName = String(tag).toUpperCase();
    this.attrs = attrs || {};
    this.children = [];
    this.parentNode = null;
    this._html = '';
    this._text = '';
    this.className = this.attrs.class || '';
    this.style = {};
    this.onclick = null;
    this.value = this.attrs.value || '';
  }
  get id() { return this.attrs.id || ''; }
  getAttribute(n) { if (n === 'class') return this.className || null; return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); if (n === 'class') this.className = String(v); }
  removeAttribute(n) { delete this.attrs[n]; if (n === 'class') this.className = ''; }
  set innerHTML(v) { this._html = String(v); this._text = textOf(this._html); this.children = []; parseFragment(this._html, this); }
  get innerHTML() { return this._html; }
  set textContent(v) { this._text = String(v); this._html = ''; this.children = []; }
  get textContent() { return this._text; }
  querySelectorAll(sel) { return queryAll(this, sel); }
  querySelector(sel) { return queryAll(this, sel)[0] || null; }
}

function* descendants(el) { for (const c of el.children) { yield c; yield* descendants(c); } }
function matchCompound(el, comp) {
  const parts = comp.match(/[#.][A-Za-z0-9_-]+|\[[a-zA-Z-]+(?:="[^"]*")?\]/g) || [];
  const classes = String(el.className || '').split(/\s+/).filter(Boolean);
  return parts.every(p => {
    if (p[0] === '#') return el.id === p.slice(1);
    if (p[0] === '.') return classes.includes(p.slice(1));
    const m = /^\[([a-zA-Z-]+)(?:="([^"]*)")?\]$/.exec(p);
    if (!(m[1] in el.attrs)) return false;
    return m[2] === undefined || el.attrs[m[1]] === m[2];
  });
}
function matchSelector(el, sel) {
  const comps = sel.trim().split(/\s+/);
  if (!matchCompound(el, comps[comps.length - 1])) return false;
  let node = el.parentNode, i = comps.length - 2;
  while (i >= 0 && node && node.tagName !== '#DOCUMENT') { if (matchCompound(node, comps[i])) i--; node = node.parentNode; }
  return i < 0;
}
function queryAll(root, selector) {
  const sels = String(selector).split(',').map(s => s.trim()).filter(Boolean);
  const out = [];
  for (const el of descendants(root)) if (sels.some(s => matchSelector(el, s))) out.push(el);
  return out;
}

function storageApi(map) {
  return { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: k => { map.delete(k); } };
}

// 用真实页面的 <body>（脚本块剥掉）建沙箱并执行真实引擎；返回句柄
function boot(page, { search = '', storage = new Map() } = {}) {
  const html = fs.readFileSync(path.join(PUB, page), 'utf8');
  const bodyTag = /<body([^>]*)>/.exec(html);
  const bodyHtml = html.slice(bodyTag.index + bodyTag[0].length, html.lastIndexOf('</body>')).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  const attrs = {};
  (bodyTag[1].match(/[a-zA-Z-]+="[^"]*"/g) || []).forEach(s => { const m = /([a-zA-Z-]+)="([^"]*)"/.exec(s); attrs[m[1]] = m[2]; });
  const body = new El('body', attrs);
  body.innerHTML = bodyHtml;
  const documentEl = new El('#document', {});
  body.parentNode = documentEl;
  documentEl.children.push(body);
  const events = [];
  const timers = [];
  const document = {
    body, readyState: 'complete',
    getElementById(id) { for (const el of descendants(documentEl)) if (el.id === id) return el; return null; },
    querySelector(s) { return queryAll(documentEl, s)[0] || null; },
    querySelectorAll(s) { return queryAll(documentEl, s); },
    createElement(tag) { return new El(tag, {}); },
    addEventListener() {},
  };
  const sandbox = {
    document, console: { log() {}, warn() {}, info() {}, error() {} },
    localStorage: storageApi(storage),
    location: { pathname: '/' + page, search, href: 'https://www.dellai.xyz/' + page + search },
    navigator: { userAgent: 'node' },
    setTimeout: fn => { timers.push(fn); return timers.length; }, setInterval: () => 0, clearInterval() {}, clearTimeout() {},
    fetch: () => Promise.resolve({ ok: false, json: () => Promise.resolve({ ok: false }) }),
    URLSearchParams,
  };
  sandbox.window = sandbox;
  sandbox.alTrack = (ev, props) => { events.push([ev, props || {}]); };
  vm.createContext(sandbox);
  new vm.Script(ENGINE, { filename: 'fortune_daily.js' }).runInContext(sandbox);
  const flushTimers = () => { while (timers.length) timers.shift()(); };
  return { sandbox, document, events, storage, flushTimers, FD: sandbox.FortuneDaily };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const HUB = 'daily-fortune.html';

// ── A. 牌库 ───────────────────────────────────────────────────────────────
const FD0 = boot(HUB).FD;
const TAROT = FD0.TAROT;
check('A1 牌库 78 张（22 大阿卡纳 + 56 小阿卡纳）', TAROT.length === 78 && TAROT.filter(c => MAJOR_SLUGS.has(c.slug)).length === 22,
  `${TAROT.length} 张，大牌 ${TAROT.filter(c => MAJOR_SLUGS.has(c.slug)).length}`);
check('A2 slug 与牌名都唯一', new Set(TAROT.map(c => c.slug)).size === 78 && new Set(TAROT.map(c => c.n)).size === 78);
check('A3 引擎牌库与 scripts/tarot/deck.json 一致（slug / 牌名 / 正逆位短语）',
  same(TAROT.map(c => [c.slug, c.n, c.up, c.rev]), DECK_JSON.map(c => [c.slug, c.name, c.up, c.rev])));
const diskPages = new Set(fs.readdirSync(path.join(PUB, 'guide', 'tarot')).filter(f => f.endsWith('.html')).map(f => f.replace(/\.html$/, '')));
const withPage = TAROT.filter(c => c.page === 1).map(c => c.slug);
check('A4 page=1 的牌都有牌义页文件（不出死链）', withPage.every(s => diskPages.has(s)), withPage.filter(s => !diskPages.has(s)).join(','));
check('A5 已有牌义页的牌都标了 page=1（同步脚本没漏跑）',
  TAROT.filter(c => diskPages.has(c.slug)).every(c => c.page === 1), TAROT.filter(c => diskPages.has(c.slug) && c.page !== 1).map(c => c.slug).join(','));
check('A6 正逆位短语都是 3–9 字', TAROT.every(c => c.up.length >= 3 && c.up.length <= 9 && c.rev.length >= 3 && c.rev.length <= 9));
const bySlug = Object.fromEntries(TAROT.map(c => [c.slug, c]));

// ── B. compute：确定性、三张不重复、覆盖全牌库、逆位比例 ─────────────────
const SIGNS = FD0.SIGNS.map(s => s.slug), TOPICS = FD0.TOPICS.map(t => t.slug);
const a = FD0.compute('scorpio', 'career', 0), b = FD0.compute('scorpio', 'career', 0);
check('B1 同一日期 × 星座 × 主题两次计算结果完全一致', same(a, b));
check('B2 跨沙箱实例结果一致（不依赖任何运行时状态）', same(a, boot(HUB).FD.compute('scorpio', 'career', 0)));
check('B3 换一天牌面就换（明天 ≠ 今天）', !same(a.tarot, FD0.compute('scorpio', 'career', 1).tarot));
const shapeOk = (info) => Array.isArray(info.tarot) && info.tarot.length === 3
  && same(info.tarot.map(c => c.pos), ['过去', '现在', '建议'])
  && new Set(info.tarot.map(c => c.slug)).size === 3
  && info.tarot.every(c => { const d = bySlug[c.slug]; return !!d && c.n === d.n && c.text === (c.rev ? d.rev : d.up) && c.page === (d.page ? 1 : 0); });
check('B4 三张牌不重复、位置顺序 过去/现在/建议、正逆位短语与牌库对应', shapeOk(a), JSON.stringify(a.tarot));
check('B5 非法星座 / 主题不抛错（回落到默认值）', (() => { try { return shapeOk(FD0.compute('nope', 'nope', 0)); } catch (e) { return false; } })());

const seen = new Set(); let revCount = 0, total = 0; const perPos = [0, 0, 0]; let allShapeOk = true;
for (const s of SIGNS) for (const t of TOPICS) for (let d = 0; d < 90; d++) {
  const info = FD0.compute(s, t, d);
  if (!shapeOk(info)) allShapeOk = false;
  info.tarot.forEach((c, i) => { seen.add(c.slug); total++; if (c.rev) { revCount++; perPos[i]++; } });
}
const minorsSeen = [...seen].filter(s => !MAJOR_SLUGS.has(s)).length;
check('B6 12 星座 × 15 主题 × 90 天共 16,200 次抽牌，每次都是合法三张', allShapeOk);
check('B7 全牌库都被抽到过（78 张齐全，小阿卡纳 56 张都在内）', seen.size === 78 && minorsSeen === 56, `抽到 ${seen.size} 张，小牌 ${minorsSeen} 张`);
const revRate = revCount / total;
check('B8 逆位比例在 22%–42%（设计值 32%）', revRate >= 0.22 && revRate <= 0.42, (revRate * 100).toFixed(1) + '%');
check('B9 三个位置逆位比例相近（没有哪个位置永远正位）', perPos.every(n => Math.abs(n / (total / 3) - revRate) < 0.03), perPos.join('/'));

// ── C. 合并页（完整仪式）─────────────────────────────────────────────────
const H1 = boot(HUB);          // 默认：无 ?sign=、无记忆
const ritual = H1.document.getElementById('df-ritual');
const cards = ritual.querySelectorAll('.df-card');
check('C1 仪式区渲染出 3 张背面朝上的牌', cards.length === 3 && /df-tarot3/.test(ritual.innerHTML), cards.length + ' 张');
const mounted = FD0.compute('libra', 'today', 0);
check('C1b 默认进来按页面默认星座（天秤）渲染', H1.document.getElementById('df-ritual').innerHTML.includes(mounted.sign.name)
  && cards.every((c, i) => c.querySelector('.df-back').textContent.includes(['过去', '现在', '建议'][i])));
// 今天抽到「有牌义页的牌」的星座：链接相关的断言必须在真有链接的牌面上做，否则是空转
const linkSign = SIGNS.find(s => FD0.compute(s, 'today', 0).tarot.some(c => c.page)) || SIGNS[0];
const HL = boot(HUB, { search: '?sign=' + linkSign });
const ritualL = HL.document.getElementById('df-ritual');
const mountedL = FD0.compute(linkSign, 'today', 0);
const withLinks = mountedL.tarot.filter(c => c.page);
check('C2 「牌义详解」链接数 = 抽到的牌里有牌义页的张数（样本星座 ' + linkSign + ' 抽到 ' + withLinks.length + ' 张）', withLinks.length >= 1
  && ritualL.querySelectorAll('.df-cardlink').length === withLinks.length,
  `${ritualL.querySelectorAll('.df-cardlink').length} 个链接 / ${withLinks.length} 张有页`);
const links = ritualL.querySelectorAll('.df-cardlink');
check('C3 每个链接指向对应牌的牌义页，且页面文件存在', withLinks.length >= 1 && links.every(l => {
  const href = l.getAttribute('href') || '', card = l.getAttribute('data-card') || '';
  return !!bySlug[card] && href.startsWith('/guide/tarot/' + card + '.html?') && diskPages.has(card) && withLinks.some(c => c.slug === card);
}), links.map(l => l.getAttribute('href')).join(' | '));
check('C4 没有牌义页的牌不出链接', mountedL.tarot.filter(c => !c.page).every(c => !ritualL.innerHTML.includes('/guide/tarot/' + c.slug + '.html')));
const fronts = ritualL.querySelectorAll('.df-card').map(c => c.querySelector('.df-front'));
check('C5 牌面文字 = 牌名 + 正/逆 + 牌库短语（+ 有页的牌带链接文字）', fronts.every((f, i) => {
  const c = mountedL.tarot[i];
  return f.textContent.includes(c.n) && f.textContent.includes(c.rev ? '逆' : '正') && f.textContent.includes(c.text)
    && (c.page ? f.textContent.includes('牌义详解') : !f.textContent.includes('牌义详解'));
}), fronts.map(f => f.textContent).join(' | '));
cards.forEach(c => c.onclick());
check('C6 点牌翻开（flipped），tarot_draw 埋点 3 条且 index 0/1/2', cards.every(c => c.className.indexOf('flipped') >= 0)
  && same(H1.events.filter(e => e[0] === 'tarot_draw').map(e => e[1].index), [0, 1, 2]));
cards[0].onclick();
check('C7 已翻开的牌再点不重复计数', H1.events.filter(e => e[0] === 'tarot_draw').length === 3);
links[0].onclick();
const cg = HL.events.filter(e => e[0] === 'card_guide_click');
check('C8 点「牌义详解」上报 card_guide_click（card / index / where=ritual）', cg.length === 1 && cg[0][1].card === links[0].getAttribute('data-card')
  && String(cg[0][1].index) === links[0].getAttribute('data-i') && cg[0][1].where === 'ritual' && cg[0][1].sign === linkSign, JSON.stringify(cg));
check('C9 默认星座天秤座，fortune_compute 带 sign_source=default', H1.events.some(e => e[0] === 'fortune_compute' && e[1].sign === 'libra' && e[1].sign_source === 'default')
  && H1.document.querySelectorAll('#df-signs .df-sign.on').map(x => x.getAttribute('data-sign')).join() === 'libra');
check('C10 15 个主题锚点都渲染了今日内容，塔罗牌与 compute 一致', H1.document.getElementById('df-live-today').textContent.includes(FD0.compute('libra', 'today', 0).tarot[1].n)
  && TOPICS.every(t => /分/.test(H1.document.getElementById('df-live-' + t).textContent)));

const H2 = boot(HUB, { search: '?sign=scorpio&utm_source=fortune&utm_medium=longtail_unlock' });
check('C11 ?sign=scorpio 进来就是天蝎座（sign_source=url），高亮按钮跟着切', H2.document.body.getAttribute('data-sign') === 'scorpio'
  && H2.events.some(e => e[0] === 'fortune_compute' && e[1].sign_source === 'url')
  && H2.document.querySelectorAll('#df-signs .df-sign.on').map(x => x.getAttribute('data-sign')).join() === 'scorpio'
  && H2.document.getElementById('df-ritual').innerHTML.includes('天蝎座'));
const H3 = boot(HUB, { storage: new Map([['df_sign_v1', 'pisces']]) });
check('C12 记住的星座（上次选的双鱼）下次打开直接生效（sign_source=saved）', H3.document.body.getAttribute('data-sign') === 'pisces'
  && H3.events.some(e => e[0] === 'fortune_compute' && e[1].sign_source === 'saved'));
const H4 = boot(HUB, { search: '?sign=not-a-sign', storage: new Map([['df_sign_v1', 'taurus']]) });
check('C13 非法 ?sign= 不抛错，回落到记住的星座', H4.document.body.getAttribute('data-sign') === 'taurus');
H3.sandbox.FortuneDaily.selectSign('leo');
check('C14 切换星座：立即重渲染为狮子座、写入记忆、上报 sign_select', H3.document.body.getAttribute('data-sign') === 'leo'
  && H3.storage.get('df_sign_v1') === 'leo' && H3.document.getElementById('df-ritual').innerHTML.includes('狮子座')
  && H3.events.some(e => e[0] === 'sign_select' && e[1].sign === 'leo')
  && H3.document.querySelectorAll('#df-signs .df-sign.on').map(x => x.getAttribute('data-sign')).join() === 'leo');
const H5 = boot(HUB, { storage: H3.storage });
check('C15 带 C14 的记忆重新打开 → 狮子座（跨访问记住）', H5.document.body.getAttribute('data-sign') === 'leo' && H5.events.some(e => e[0] === 'fortune_compute' && e[1].sign === 'leo' && e[1].sign_source === 'saved'));

// ── D. 长尾页（紧凑模式）─────────────────────────────────────────────────
// 同样挑一个「今日一牌」正好有牌义页的页面，链接断言才不是空转
let LS = 'scorpio', LT = 'career';
outer: for (const s of SIGNS) for (const t of TOPICS) if (FD0.compute(s, t, 0).tarot[1].page) { LS = s; LT = t; break outer; }
const LONG = `fortune/${LS}/${LT}.html`;
const L1 = boot(LONG, { storage: new Map([['df_sign_v1', 'leo']]) });
const today = L1.document.getElementById('df-today');
const one = FD0.compute(LS, LT, 0).tarot[1];
const llinks = today.querySelectorAll('.df-cardlink');
check(`D1 今日一牌 = compute 的「现在」位那张（样本 ${LONG}）`, one.page === 1 && today.innerHTML.includes('今日一牌 · ' + one.n) && today.innerHTML.includes(one.text), one.slug + ' page=' + one.page);
check('D2 今日一牌有牌义页才出链接，且文件存在', llinks.length === 1 && llinks.every(l => diskPages.has(l.getAttribute('data-card'))
  && (l.getAttribute('href') || '').startsWith('/guide/tarot/' + one.slug + '.html')), `${llinks.length} 个链接，牌=${one.slug} page=${one.page}`);
llinks[0].onclick();
check('D3 长尾页点链接上报 where=today_card、星座=页面星座', L1.events.some(e => e[0] === 'card_guide_click' && e[1].where === 'today_card' && e[1].sign === LS && e[1].topic === LT));
check('D4 长尾页固定用页面自己的星座（记忆里的狮子座不覆盖页面星座）', L1.document.body.getAttribute('data-sign') === LS && LS !== 'leo'
  && L1.events.some(e => e[0] === 'fortune_compute' && e[1].sign === LS && e[1].sign_source === 'page'));
const deep = L1.document.getElementById('df-deep');
check('D5 按钮文案 = 看段视频抽完整三牌阵', /抽完整三牌阵/.test(deep.textContent));
deep.onclick(); L1.flushTimers();
check('D6 无广告 SDK 时走兜底解锁，落到合并页并带上本页星座', L1.events.some(e => e[0] === 'deep_unlock_click' && e[1].placement === 'tarot_deep_unlock')
  && L1.events.some(e => e[0] === 'ad_fallback' && e[1].placement === 'tarot_deep_unlock' && e[1].reason === 'sdk_missing')
  && L1.sandbox.location.href === '/daily-fortune.html?sign=' + LS + '&utm_source=fortune&utm_medium=longtail_unlock&utm_campaign=tarot', L1.sandbox.location.href);
const noPage = SIGNS.map(s => [s, TOPICS.find(t => !FD0.compute(s, t, 0).tarot[1].page)]).find(x => x[1]);
if (noPage) {
  const L2 = boot(`fortune/${noPage[0]}/${noPage[1]}.html`);
  check('D7 今日一牌没有牌义页的页面不出链接', L2.document.getElementById('df-today').querySelectorAll('.df-cardlink').length === 0
    && !L2.document.getElementById('df-today').innerHTML.includes('/guide/tarot/'));
} else check('D7 （今天所有页面的今日一牌都有牌义页，跳过）', true);

// ── E. 生成页面的接线：顶栏依赖、静态入口、版本号新鲜度 ────────────────────
const ver = f => crypto.createHash('md5').update(fs.readFileSync(path.join(PUB, f))).digest('hex').slice(0, 10);
const pages = [HUB, 'fortune/index.html'];
for (const s of SIGNS) for (const t of TOPICS) pages.push(`fortune/${s}/${t}.html`);
let navOk = 0, dead = [], libOk = 0, stale = [];
const ASSETS = ['sitemap.js', 'nav.js', 'footer.js', 'track.js', 'pub_sdk.js', 'fortune_daily.js', 'ai-stream.js'];
for (const p of pages) {
  const html = fs.readFileSync(path.join(PUB, p), 'utf8');
  const iS = html.indexOf('<script src="/sitemap.js?v='), iN = html.indexOf('<script src="/nav.js?v=');
  if (iS >= 0 && iN > iS) navOk++;
  if (html.includes('href="/guide/tarot/index.html"') && html.includes('href="/guide/tarot/spreads/three-card.html"')) libOk++;
  for (const m of html.matchAll(/href="(\/(?:guide\/tarot|fortune|daily-fortune)[^"#?]*)[^"#]*"/g)) {
    const rel = m[1].replace(/^\//, '').replace(/\/$/, 'index.html');
    if (!fs.existsSync(path.join(PUB, rel))) dead.push(p + ' → ' + m[1]);
  }
  for (const f of ASSETS) {
    const m = html.match(new RegExp('src="/' + f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\?v=([0-9a-f]{10})"'));
    if (m && m[1] !== ver(f)) stale.push(p + ' → ' + f + ' 页面 ' + m[1] + ' ≠ 实际 ' + ver(f));
  }
}
check(`E1 ${pages.length} 个页面都在 nav.js 之前加载 sitemap.js（顶栏能渲染）`, navOk === pages.length, `${navOk}/${pages.length}`);
check(`E2 ${pages.length} 个页面都有塔罗牌义库静态入口（目录 + 三牌阵）`, libOk === pages.length, `${libOk}/${pages.length}`);
check('E3 页面里指向 /guide/tarot、/fortune、/daily-fortune 的站内链接全部有对应文件', dead.length === 0, dead.slice(0, 5).join(' ; '));
check('E4 页面上的资源版本号 = 工作区文件实际哈希（改了引擎必须重新生成页面）', stale.length === 0, stale.slice(0, 4).join(' ; '));

// ── 输出 ──────────────────────────────────────────────────────────────────
let pass = 0;
for (const [name, ok, detail] of checks) {
  console.log((ok ? '  ✓ ' : '  ✗ ') + name + (ok ? '' : '   ← ' + detail));
  if (ok) pass++;
}
console.log(`\n${pass}/${checks.length} 通过`);
process.exit(pass === checks.length ? 0 : 1);
