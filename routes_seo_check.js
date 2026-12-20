/* routes_seo_check.js —— 免费工具：AI 落地页体检（SEO / GEO）
 *
 * 为什么外置：与 routes_creative_auto.js / routes_ltv.js 同一纪律 ——
 *   不再往 755KB 的 server.js 里插路由（历史上插路由插出过"整站 404"的事故）。
 *
 * 为什么要有它：/tool/seo-check.html 与增长优化页此前都在调 /api/seo-check，
 *   但服务端【从来没有这条路由】（实测 404）→ 那个"AI 增长服务"卡片是个点了必报错的假功能。
 *   把它挪到官网免费工具区之前必须让它真的能算，否则只是把坏东西放得更加显眼。
 *
 * 安全（必须，别删）：本接口会去抓【用户任意指定的 URL】，是典型 SSRF 面：
 *   ① 只允许 http / https；
 *   ② 域名先 DNS 解析，解析出的 IP 落在私有网段 / 回环 / 链路本地 / 云元数据地址 → 拒绝；
 *   ③ 只 GET、不跟随自动重定向（要跟随就逐跳重新做一遍上面的校验，最多 2 跳）；
 *   ④ 超时 8s、响应体截断 512KB；
 *   ⑤ 结果按 URL 内存缓存 5 分钟（防止同一个 URL 被反复抓取，也防止被当成打别人的放大器）。
 *
 * 口径：只读、不需要登录（免费工具）；拿不到就明说拿不到，不编造分数。
 * R1 落地页健康：成功体检落 landing_check（source=public-tool，append 时间序列）——
 *   落库失败静默（不阻塞免费工具响应）；同时暴露 runSeoCheck 供巡检/控制台复用（含 SSRF 防护）。
 */
'use strict';
const dns = require('dns');
const lookup = dns.promises.lookup;
const landingHealth = require('./landing_health');
const contentExtract = require('./content_extract');

const TIMEOUT_MS = 8000;
const MAX_BYTES = 512 * 1024;
const MAX_HOPS = 2;
const CACHE_TTL_MS = 5 * 60 * 1000;
const UA = 'AppLinkBot/1.0 (+https://dellai.xyz/tool/seo-check.html)';

const cache = new Map();

function ipBlocked(ip) {
  const v4 = ip.includes(':') === false;
  if (!v4) {
    const s = ip.toLowerCase();
    if (s === '::1' || s === '::' || s.startsWith('fe80') || s.startsWith('fc') || s.startsWith('fd')) return true;
    return false;
  }
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return true;
  if (p[0] === 10 || p[0] === 127 || p[0] === 0) return true;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
  if (p[0] === 192 && p[1] === 168) return true;
  if (p[0] === 169 && p[1] === 254) return true;            // link-local / 云元数据 169.254.169.254
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true; // CGNAT
  return false;
}

async function hostAllowed(host) {
  if (!host) return false;
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.internal') || h.endsWith('.local')) return false;
  let addrs;
  try {
    addrs = await lookup(h, { all: true });
  } catch (e) {
    return false; // 解析不出来就别去碰
  }
  if (!addrs || !addrs.length) return false;
  return !addrs.some((a) => ipBlocked(a.address));
}

function safeUrl(raw) {
  let u;
  try { u = new URL(raw); } catch (e) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  return u;
}

async function grab(u) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  const t0 = Date.now();
  try {
    const r = await fetch(u.href, {
      method: 'GET', redirect: 'manual', signal: ac.signal,
      headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' },
      size: MAX_BYTES
    });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      return { redirect: r.headers.get('location'), status: r.status };
    }
    const buf = Buffer.from(await r.arrayBuffer());
    const body = buf.slice(0, MAX_BYTES).toString('utf8');
    return {
      status: r.status, ms: Date.now() - t0, body,
      contentType: r.headers.get('content-type') || ''
    };
  } catch (e) {
    return { error: String(e && e.message || e), ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

function pick(html, re) {
  const m = html.match(re);
  return m ? String(m[1] || '').trim() : '';
}
function countOf(html, re) {
  const m = html.match(re);
  return m ? m.length : 0;
}

/* AI 爬虫可达性解析（信源第一道门，2026-11-02）：
 * 只认「整站屏蔽」（Disallow: /），部分路径限制不算——搜索与引用型爬虫只关心能不能进。
 * 口径：搜索/引用型必须放行（GPTBot/OAI-SearchBot/ChatGPT-User/PerplexityBot/ClaudeBot/Bingbot/Googlebot），
 *       纯训练型（GPTBot 兼训练、CCBot、Applebot-Extended）单独标注由站长自决。
 * 2026-12-20：补常规 Googlebot。此前名单只有 Google-Extended，Google 的实际抓取在 ai_crawler_hit 里没有记录，
 *             GSC 走通后无法对照「Google 抓了哪些页」。名单同时驱动入站来访台账（server.js UA 中间件）。 */
const AI_CRAWLERS = [
  { name: 'GPTBot', kind: 'search+train' }, { name: 'OAI-SearchBot', kind: 'search' },
  { name: 'ChatGPT-User', kind: 'user-triggered' }, { name: 'PerplexityBot', kind: 'search' },
  { name: 'ClaudeBot', kind: 'search+train' }, { name: 'Bingbot', kind: 'search(Copilot)' },
  { name: 'Googlebot', kind: 'search' }, { name: 'Google-Extended', kind: 'gemini-grounding' },
  { name: 'CCBot', kind: 'train-only' }, { name: 'Applebot-Extended', kind: 'train-only' },
];
function parseAiCrawlerAccess(robotsTxt) {
  const out = { blocked: [], allowed: [], note: '' };
  if (!robotsTxt) { out.note = 'no-robots'; return out; }
  // 按空行切组；每个组 = 连续的 User-agent 行 + 规则行
  const groups = [];
  let cur = null;
  for (const raw of String(robotsTxt).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) { cur = null; continue; }
    const ua = line.match(/^user-agent:\s*(.+)$/i);
    if (ua) {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur); }
      cur.agents.push(ua[1].trim().toLowerCase());
      continue;
    }
    if (cur) cur.rules.push(line);
  }
  for (const c of AI_CRAWLERS) {
    const g = groups.find(gr => gr.agents.includes(c.name.toLowerCase()));
    if (g && g.rules.some(r => /^disallow:\s*\/\s*$/i.test(r))) out.blocked.push(c.name);
    else out.allowed.push(c.name);
  }
  return out;
}

// 体检项：每项 0~100 分，权重不同；拿不到就是 0 并给一条可执行建议 —— 不编造
function audit(url, res) {
  const html = res.body || '';
  const checks = [];
  const add = (name, pass, weight, okMsg, badMsg) => {
    checks.push({ name, pass, weight, score: pass ? 100 : 0, msg: pass ? okMsg : badMsg });
  };

  add('页面可达', res.status >= 200 && res.status < 300, 12,
    'HTTP ' + res.status + '，' + res.ms + 'ms',
    'HTTP ' + res.status + '（不是 200，抓取/体检结果可能不完整）');

  const title = pick(html, /<title[^>]*>([\s\S]*?)<\/title>/i);
  add('标题 title', title.length >= 10 && title.length <= 70, 12,
    'title ' + title.length + ' 字：' + title.slice(0, 60),
    'title 缺失或长度不合适（建议 10~70 字）；搜索引擎与 AI 摘要都先看它');

  const desc = pick(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i) ||
    pick(html, /<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  add('描述 description', desc.length >= 50 && desc.length <= 170, 8,
    'description ' + desc.length + ' 字',
    'description 缺失或过短/过长（建议 50~170 字）；AI 答案引擎主要引用这段');

  const lang = pick(html, /<html[^>]+lang=["']([^"']+)["']/i);
  add('语言声明 lang', !!lang, 5, 'lang=' + lang, 'html 缺 lang 属性，多语种收录与朗读都会受影响');

  const viewport = /<meta[^>]+name=["']viewport["']/i.test(html);
  add('移动端 viewport', viewport, 8, '已声明 viewport', '缺 viewport meta，移动端收录与体验都会扣分');

  const h1 = countOf(html, /<h1[\s>]/gi);
  add('H1 唯一且有内容', h1 === 1, 8, 'H1 数量 = 1', 'H1 数量 = ' + h1 + '（建议恰好 1 个，AI 靠它判断页面主题）');

  const ld = /application\/ld\+json/i.test(html) || /itemtype=["']?https?:\/\/schema\.org/i.test(html);
  add('结构化数据 Schema.org', ld, 12, '检测到 JSON-LD / schema.org 标记',
    '未检测到结构化数据；加上 Organization/Product/FAQ 的 JSON-LD，AI 更容易引用你的内容');

  const imgs = html.match(/<img\b[^>]*>/gi) || [];
  const withAlt = imgs.filter((t) => /\balt=["'][^"']+["']/i.test(t)).length;
  add('图片 alt', imgs.length === 0 || withAlt / imgs.length >= 0.8, 5,
    imgs.length ? ('图片 ' + imgs.length + ' 张，带 alt ' + withAlt + ' 张') : '无图片',
    '图片 ' + imgs.length + ' 张，仅 ' + withAlt + ' 张带 alt（建议 ≥80%）');

  const scriptBytes = (html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) || [])
    .reduce((s, x) => s + x.length, 0);
  const ratio = html.length ? scriptBytes / html.length : 0;
  add('正文占比（AI 可读性）', ratio <= 0.5, 8,
    '脚本占 HTML ' + (ratio * 100).toFixed(0) + '%',
    '脚本占 HTML ' + (ratio * 100).toFixed(0) + '%（>50% 时抓取器容易只看到脚本，读不到正文）');

  const canonical = pick(html, /<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i);
  add('canonical 规范链接', !!canonical, 4, canonical.slice(0, 80), '未声明 canonical，重复内容容易分散权重');

  const noindex = /<meta[^>]+name=["']robots["'][^>]+content=["'][^"']*noindex/i.test(html);
  add('未被 noindex 屏蔽', !noindex, 8, '允许收录', '页面带 noindex，搜索引擎不会收录（确认这不是误配）');

  // 2026-12-03：从「脚本占比」代理指标升级为真去噪 + 段落判定
  const quotable = contentExtract.analyze(html);
  add('可整段引用的正文', quotable.pass, 10,
    quotable.paragraphs + ' 段正文 / ' + quotable.quotable_blocks + ' 段可引用 / ' + quotable.data_points + ' 个数据点',
    quotable.reasons.join('；') || '正文缺少可整段引用的段落');

  const total = checks.reduce((s, c) => s + c.weight, 0);
  const got = checks.reduce((s, c) => s + c.weight * (c.score / 100), 0);
  const finalScore = total ? Math.round((got / total) * 100) : 0;

  const suggestions = checks.filter((c) => !c.pass).map((c) => c.name + '：' + c.msg);
  if (!suggestions.length) suggestions.push('各项检查均通过；正文已具备可整段引用的结构，继续保持数据点更新。');

  return { url, finalScore, suggestions, checks, quotable, score_version: 2, status: res.status, ms: res.ms };
}

/* 门户文件探测三态（2026-11-12 自吃狗粮整改）：
 * 旧 probe 只认 status===200，跨洋回环/边缘抖动导致 4s 超时就返回 false，
 * 于是同一份报告出现「100/100 各项检查均通过」+「缺 /robots.txt」的自相矛盾
 * （public/robots.txt 其实一直存在，是探测假阳性）。
 * 现在区分：present(200) / missing(明确 404) / unknown(超时、网络错误、非预期状态码)。
 * 只有 missing 才生成「缺」建议；unknown 单独记为「未能判定」，不算缺失、不扣分。
 * 两处调用（/api/seo-check 与 runSeoCheck）共用本函数，避免口径漂移。 */
const PORTAL_TIMEOUT_MS = 6000;
async function probePortal(finalUrl, p) {
  let url;
  try { url = new URL(p, finalUrl).href; } catch (e) { return { state: 'unknown', body: '', reason: 'bad url' }; }
  let reason = 'unreachable';
  for (let attempt = 0; attempt < 2; attempt++) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), PORTAL_TIMEOUT_MS);
    try {
      const r = await fetch(url, {
        method: 'GET', redirect: 'manual', signal: ac.signal, headers: { 'User-Agent': UA }
      });
      clearTimeout(timer);
      if (r.status === 200) {
        let body = '';
        if (p === '/robots.txt') {
          try { body = (await r.text()).slice(0, 32 * 1024); } catch (e) {}
        }
        return { state: 'present', body };
      }
      if (r.status === 404) return { state: 'missing', body: '' };
      reason = 'HTTP ' + r.status;
    } catch (e) {
      clearTimeout(timer);
      reason = String((e && e.message) || e);
    }
  }
  return { state: 'unknown', body: '', reason };
}

module.exports = function (ctx) {
  const { app, pool } = ctx;
  const _sec = ctx.security || null;

  app.get('/api/seo-check', async (req, res) => {
    const raw = String(req.query.url || '').trim();
    if (!raw) return res.status(400).json({ error: 'url 必填' });
    const u = safeUrl(/^https?:\/\//i.test(raw) ? raw : ('https://' + raw));
    if (!u) return res.status(400).json({ error: '只支持 http/https，且不能带用户名密码' });
    if (!(await hostAllowed(u.hostname))) {
      return res.status(400).json({ error: '该域名解析到内网/保留地址，不予抓取（防 SSRF）' });
    }

    const key = u.href;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return res.json(Object.assign({ ok: true, cached: true }, hit.data));
    }

    let cur = u, out = null;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const r = await grab(cur);
      if (r.error) return res.json({ ok: false, error: '抓取失败：' + r.error });
      if (r.redirect) {
        const nxt = safeUrl(new URL(r.redirect, cur).href);
        if (!nxt || !(await hostAllowed(nxt.hostname))) {
          return res.status(400).json({ error: '重定向目标不合法（内网/非 http），已中止' });
        }
        cur = nxt; continue;
      }
      out = { res: r, finalUrl: cur.href };
      break;
    }
    if (!out) return res.json({ ok: false, error: '重定向次数过多' });

    const data = audit(out.finalUrl, out.res);
    const llmsProbe = await probePortal(out.finalUrl, '/llms.txt');
    const robotsProbe = await probePortal(out.finalUrl, '/robots.txt');
    data.hasLlmsTxt = llmsProbe.state === 'present';
    data.hasRobotsTxt = robotsProbe.state === 'present';
    data.robotsTxtBody = robotsProbe.body || '';
    data.portalProbe = { llms: llmsProbe.state, robots: robotsProbe.state };
    // 只有明确 404 才说「缺」；超时/边缘不稳是「未能判定」，不冒充缺失，避免 100 分与建议打架。
    if (llmsProbe.state === 'missing') data.suggestions.push('缺 /llms.txt：它是给 AI 答案引擎的"站点说明卡"，建议补一份（纯文本即可）。');
    if (robotsProbe.state === 'missing') data.suggestions.push('缺 /robots.txt：建议补一份，至少声明 sitemap 与允许抓取的路径。');
    if (llmsProbe.state === 'unknown' || robotsProbe.state === 'unknown') {
      data.portalProbeNote = '门户文件本次探测未完成（超时或边缘不稳），不等同于缺失，可在源站直查或稍后重跑。';
    }

    // AI 爬虫可达性（信源第一道门，2026-11-02）：被搜索型 AI 爬虫整站屏蔽 = 永远进不了信源池。
    // 只探测不扣分（口径纪律：新增检查项先进探测，灰度后再决定是否计入健康分）。
    data.aiCrawlerAccess = parseAiCrawlerAccess(data.robotsTxtBody || '');
    if (data.aiCrawlerAccess.blocked.length) {
      data.suggestions.push('robots.txt 整站屏蔽了 AI 抓取器：' + data.aiCrawlerAccess.blocked.join('、') +
        ' —— 这些引擎将无法抓取与引用你的页面（等于退出 AI 信源池）。确认是否有意为之。');
    }

    // R3.5：同一 URL 再次查询带出与上次分差——"看到自己的进步"是免费→注册的最强转化时刻
    // diff 字段必须在 cache.set 之前写入，否则 5 分钟缓存内的重复查询拿不到
    let prevScore = null;
    if (pool) {
      const prev = await landingHealth.latestOf(pool, out.finalUrl).catch(() => null);
      prevScore = prev ? Number(prev.score) : null;
      if (prevScore != null) { data.prev_score = prevScore; data.score_diff = data.finalScore - prevScore; }
    }

    cache.set(key, { at: Date.now(), data });
    // R1：成功体检落 landing_check（时间序列）；失败静默，不阻塞免费工具
    if (pool) landingHealth.recordCheck(pool, { url: out.finalUrl, score: data.finalScore, findings: data, source: 'public-tool' }).catch(() => {});
    res.json(Object.assign({ ok: true, cached: false }, data));
  });

  // ── R-J：Agent 化改造服务交付工具（2026-11-03，BP §5.0 L2）─────────
  // 共用守卫：safeUrl/hostAllowed/限跳——护栏只此一份，不另写抓取逻辑。
  async function fetchFinal(raw) {
    let u = safeUrl(/^https?:\/\//i.test(raw) ? raw : ('https://' + String(raw || '').trim()));
    if (!u) return { error: '只支持 http/https，且不能带用户名密码' };
    if (!(await hostAllowed(u.hostname))) return { error: '该域名解析到内网/保留地址，不予抓取（防 SSRF）' };
    let cur = u, out = null;
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      const r = await grab(cur);
      if (r.error) return { error: '抓取失败：' + r.error };
      if (r.redirect) {
        const nxt = safeUrl(new URL(r.redirect, cur).href);
        if (!nxt || !(await hostAllowed(nxt.hostname))) return { error: '重定向目标不合法，已中止' };
        cur = nxt; continue;
      }
      out = { res: r, finalUrl: cur.href, u: cur };
      break;
    }
    return out || { error: '重定向次数超限' };
  }
  async function probePath(u, path) {
    let cur = new URL(path, u);   // grab 期望 URL 对象（fetch u.href），传字符串会炸
    for (let hop = 0; hop < 3; hop++) {
      const r = await grab(cur);
      if (r.error || !r.redirect) return r;
      const nxt = safeUrl(new URL(r.redirect, cur).href);
      if (!nxt || !(await hostAllowed(nxt.hostname))) return { status: 400, body: '' };
      cur = nxt;
    }
    return { status: 400, body: '' };
  }

  // ① llms.txt 草稿生成器：URL → 站点结构化摘要（llms.txt 约定）。
  //    交付物形态：客户把返回文本存为站点根目录 /llms.txt —— Agent 化改造 L2 线的核心交付物。
  app.get('/api/seo/llms-generate', async (req, res) => {
    const raw = String(req.query.url || '').trim();
    if (!raw) return res.status(400).json({ error: 'url 必填' });
    const f = await fetchFinal(raw);
    if (f.error) return res.status(400).json({ ok: false, error: f.error });
    const html = f.res.body || '';
    const u = f.u;
    const strip = (x) => String(x || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const title = strip(pick(html, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i)) ||
                  strip(pick(html, /<title[^>]*>([^<]+)<\/title>/i)) || u.hostname;
    const desc = strip(pick(html, /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i)) ||
                 strip(pick(html, /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i)) || '';
    const h1 = strip(pick(html, /<h1[^>]*>([\s\S]{0,200}?)<\/h1>/i)).slice(0, 120);
    const h2s = (html.match(/<h2[^>]*>([\s\S]{0,200}?)<\/h2>/gi) || []).map(x => strip(x)).filter(Boolean).slice(0, 6);
    const email = strip(pick(html, /[\w.+-]+@[\w-]+\.[\w.]{2,10}/)).slice(0, 80);
    // 同源主要链接（导航/栏目），去重取前 10
    const links = [];
    const seenHref = new Set();
    const re = /<a[^>]+href=["'](\/[^"#]*|https?:\/\/[^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi;
    let m;
    while ((m = re.exec(html)) && links.length < 10) {
      const href = m[1], t = strip(m[2]).slice(0, 60);
      if (!t) continue;
      const abs = href.startsWith('http') ? href : new URL(href, u).href;
      if (!abs.startsWith(u.origin)) continue;
      if (seenHref.has(abs)) continue;
      seenHref.add(abs); links.push({ t, abs });
    }
    const today = new Date().toISOString().slice(0, 10);
    let out = '# ' + title + '\n\n';
    if (desc) out += '> ' + desc + '\n\n';
    out += '本文件是给 AI 助手与 Agent 的站点结构化摘要（llms.txt 约定）。草稿由 AppLink Agent 化改造工具于 ' + today + ' 自动生成——建议人工校对后放到站点根目录 /llms.txt。\n\n';
    if (h1 && h1 !== title) out += '## 主页\n- [' + h1 + '](' + f.finalUrl + ')\n\n';
    if (h2s.length) out += '## 主要内容\n' + h2s.map(h => '- ' + h).join('\n') + '\n\n';
    if (links.length) out += '## 站点入口\n' + links.map(l => '- [' + l.t + '](' + l.abs + ')').join('\n') + '\n\n';
    if (email) out += '## 联系\n- [联系我们](mailto:' + email + ')\n\n';
    out += '## 给 Agent 的使用说明\n- 引用本页内容时请注明来源：' + f.finalUrl + '\n- 扩展上下文（每页正文摘要）可按 llms-full 约定扩展——如需代做，联系 AppLink。';
    res.json({ ok: true, url: f.finalUrl, llms_txt: out,
      usage: '将 llms_txt 内容保存为站点根目录 /llms.txt，并提交到搜索引擎与 AI 引擎可发现的位置。' });
  });

  // ② AdCP 就绪报告：按 agentic commerce 术语逐项体检，给"改造前 vs 后"的基线。
  app.get('/api/seo/adcp-readiness', async (req, res) => {
    const raw = String(req.query.url || '').trim();
    if (!raw) return res.status(400).json({ error: 'url 必填' });
    const f = await fetchFinal(raw);
    if (f.error) return res.status(400).json({ ok: false, error: f.error });
    const html = f.res.body || '';
    const u = f.u;
    const items = [];
    const add = (item, ok, weight, fix) => items.push({ item, ok: !!ok, weight, fix: ok ? '' : fix });
    add('HTTPS', u.protocol === 'https:', 10, '全站 HTTPS——agent 默认拒绝在非安全连接上交易');
    let robotsTxt = '';
    try { const rr = await probePath(u, '/robots.txt'); if (rr.body && rr.status < 300) robotsTxt = rr.body; } catch (e) {}
    const ai = parseAiCrawlerAccess(robotsTxt);
    const agentBlocked = ai.blocked.filter(b => /GPTBot|PerplexityBot|ClaudeBot|OAI-SearchBot/.test(b));
    add('AI 爬虫放行（robots.txt）', agentBlocked.length === 0, 15,
      agentBlocked.length ? 'robots.txt 屏蔽了 ' + agentBlocked.join('/') + '——引用型 agent 进不来，等于退出候选集' : '');
    let llms = null;
    try { const lr = await probePath(u, '/llms.txt'); if (lr.status >= 200 && lr.status < 300) llms = lr.body; } catch (e) {}
    add('llms.txt（Agent 发现入口）', !!llms, 20, '缺 /llms.txt：agent 无法高效了解你——用本工具的 llms.txt 生成器产出草稿');
    const hasLd = /application\/ld\+json/i.test(html);
    add('JSON-LD 结构化数据', hasLd, 15, '缺 JSON-LD：agent 读不懂你的商品/服务——加 Product/Service/Organization 标记');
    const ldTypes = (html.match(/"@type"\s*:\s*"([^"]+)"/g) || []).map(x => x.replace(/"@type"\s*:\s*"/, '').replace('"', ''));
    const hasBiz = ldTypes.some(t => /product|service|organization|offer|faq/i.test(t));
    add('商业实体标记（Product/Service/Organization）', hasBiz, 10, 'JSON-LD 里没有商业实体类型——agent 无法把你的内容当"可交易对象"');
    const hasOg = /property=["']og:(title|description)["']/i.test(html);
    add('OG 元数据（og:title/og:description）', hasOg, 10, '缺 OG 标签：分享与机器摘要没有可信标题');
    const hasCanonical = /rel=["']canonical["']/i.test(html);
    add('canonical URL', hasCanonical, 5, '缺 canonical：多 URL 副本会稀释 agent 的引用归属');
    add('移动 viewport', /name=["']viewport["']/i.test(html), 5, '缺 viewport：agent 渲染与移动体验双输');
    const hasContact = /mailto:|\/contact|联系我们|联系我/i.test(html);
    add('可联系性（mailto/联系入口）', hasContact, 5, '无可联系入口：agent 无法替用户完成"联系"这个动作');
    const hasPrice = /¥|\$|price|pricing|定价|价格/i.test(html);
    add('价格/商品信号', hasPrice, 10, '页面无价格信号：agent 无法判断预算匹配度——哪怕"联系我们报价"也要写明');
    const score = items.reduce((s, it) => s + (it.ok ? it.weight : 0), 0);
    res.json({ ok: true, url: f.finalUrl, score, total: 100, items,
      before_note: '本报告是改造前基线——整改后重跑本端点即可对比分数与逐项变化。',
      ld_types: ldTypes.slice(0, 8), ai_crawlers: ai });
  });

  // ── AI 爬虫来访台账（2026-11-05，入站）────────────────────────────────
  // 出站探测（上面）只回答「对方允许不允许抓」，本端点回答「谁来抓过、抓了哪些页」——
  // 数据由 server.js 的 UA 中间件落 ai_crawler_hit（按 bot×url×小时幂等去重）。
  // 发布内容后的验证闭环：跑 IndexNow → 看本台账 → 爬虫到了才算进入信源池。
  app.get('/api/seo/ai-crawler-hits', (_sec ? _sec.requireAuth('admin', 'advertiser') : (req, res, next) => next()), async (req, res) => {
    try {
      const days = Math.min(180, Math.max(1, Number(req.query.days) || 30));
      // 窗口用 DB 侧 NOW() 算：JS Date 传 mysql2 会被按连接时区序列化成字符串，与列存 UTC 有 8h 错位，
      // 边界处整批数据被滤空（2026-11-05 实测踩坑）——NOW() 在 DB 会话内自洽，无序列化环节。
      const [byBotUrl] = await pool.query('SELECT bot, url, COUNT(*) hits, MAX(created_at) last_seen FROM ai_crawler_hit WHERE created_at>=DATE_SUB(NOW(), INTERVAL ? DAY) GROUP BY bot, url ORDER BY last_seen DESC LIMIT 200', [days]);
      const [byBot] = await pool.query('SELECT bot, COUNT(*) hits, COUNT(DISTINCT url) urls, MAX(created_at) last_seen FROM ai_crawler_hit WHERE created_at>=DATE_SUB(NOW(), INTERVAL ? DAY) GROUP BY bot ORDER BY hits DESC', [days]);
      const [byDay] = await pool.query('SELECT DATE(created_at) d, COUNT(*) hits FROM ai_crawler_hit WHERE created_at>=DATE_SUB(NOW(), INTERVAL ? DAY) GROUP BY DATE(created_at) ORDER BY d DESC LIMIT 60', [days]);
      const known = AI_CRAWLERS.map(c => c.name);
      return res.json({
        ok: true, window_days: days,
        by_bot_url: byBotUrl, by_bot: byBot,
        by_day: byDay.map(r => ({ d: r.d, hits: r.hits })),
        crawlers: AI_CRAWLERS,
        never_seen: known.filter(b => !(byBot || []).some(r => r.bot === b)),
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};

// 供巡检（landing_health.patrolTick）与控制台体检复用：完整跑一次体检并返回结果。
// 含全部 SSRF 防护（safeUrl/hostAllowed/限跳），且复用 5 分钟 URL 缓存——巡检不会变成打站放大器。
// 2026-10-27：防护原语同时导出，供其他「抓用户任意 URL」的端点复用（webhook test 等）——
// 防护逻辑只允许有一份，复制一份就会出现某个新端点忘带护栏。
module.exports.safeUrl = safeUrl;
module.exports.audit = audit;   // 纯函数，供 GEO 回归直接验证权重与正文判定
module.exports.parseAiCrawlerAccess = parseAiCrawlerAccess;
module.exports.AI_CRAWLERS = AI_CRAWLERS;   // 入站来访台账（server.js UA 中间件）复用同一份名单——勿另抄一份
module.exports.hostAllowed = hostAllowed;
module.exports.runSeoCheck = async function (raw, opts) {
  const u = safeUrl(/^https?:\/\//i.test(raw) ? raw : ('https://' + String(raw || '').trim()));
  if (!u) throw new Error('只支持 http/https');
  if (!(await hostAllowed(u.hostname))) throw new Error('该域名解析到内网/保留地址，不予抓取');
  const key = u.href;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;

  // ── 自有站点抓取映射（2026-11-20 走查 P1-2）──
  // 本机发起的体检/巡检若按 landing_url 原样抓 dellai.xyz 系域名，会走公网 CF 大陆路由
  // （本机直连实测 20s 超时、边缘偶发 404 假象），健康分被网络质量污染：
  // 实测 /tool/astro.html（301→/tool/astro/ 200，完全可用）被记 "HTTP 404" → 21 分 →
  // pageQualityOf 0.90 因子，正在压低以它为落地页的计划的竞价。
  // 处理：host 命中自有主域（含全部子域）时，实际抓取映射到本机源站 origin；SSRF 判定
  // 仍按原始公网域名（hostAllowed 不变，override 的 origin 是服务端常量，不是用户输入）；
  // 缓存键 / finalUrl / 落库 url 保持原始 URL——分数时间序列仍挂原域名名下，页面零感知。
  // 清单外域名（客户站 / 竞品站 / Vercel 分流页）零影响，照常走公网。
  const o = opts || {};
  const selfDomain = String(o.selfDomain || '').toLowerCase().replace(/^www\./, '');
  const selfOrigin = String(o.selfOrigin || '');
  const isSelfHost = (host) => {
    const bare = String(host || '').toLowerCase().replace(/^www\./, '');
    if (!selfDomain || !selfOrigin) return false;
    return bare === selfDomain || bare.endsWith('.' + selfDomain);
  };
  const mapUrl = (uu) => {
    if (!uu || !isSelfHost(uu.hostname)) return uu;
    try { return new URL(selfOrigin + uu.pathname + uu.search); } catch (e) { return uu; }
  };

  let cur = u, out = null;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const r = await grab(mapUrl(cur));
    if (r.error) throw new Error('抓取失败：' + r.error);
    if (r.redirect) {
      // Location 基于"原始视角"的 cur 解析（保持公网域名身份），下一跳再经 mapUrl 决定实际抓取目标
      const nxt = safeUrl(new URL(r.redirect, cur).href);
      if (!nxt || !(await hostAllowed(nxt.hostname))) throw new Error('重定向目标不合法');
      cur = nxt; continue;
    }
    out = { res: r, finalUrl: cur.href };
    break;
  }
  if (!out) throw new Error('重定向次数过多');

  const data = audit(out.finalUrl, out.res);
  const llmsProbe = await probePortal(mapUrl(new URL(out.finalUrl)).href, '/llms.txt');
  const robotsProbe = await probePortal(mapUrl(new URL(out.finalUrl)).href, '/robots.txt');
  data.hasLlmsTxt = llmsProbe.state === 'present';
  data.hasRobotsTxt = robotsProbe.state === 'present';
  data.robotsTxtBody = robotsProbe.body || '';
  data.portalProbe = { llms: llmsProbe.state, robots: robotsProbe.state };
  if (llmsProbe.state === 'missing') data.suggestions.push('缺 /llms.txt：它是给 AI 答案引擎的"站点说明卡"，建议补一份（纯文本即可）。');
  if (robotsProbe.state === 'missing') data.suggestions.push('缺 /robots.txt：建议补一份，至少声明 sitemap 与允许抓取的路径。');
  if (llmsProbe.state === 'unknown' || robotsProbe.state === 'unknown') {
    data.portalProbeNote = '门户文件本次探测未完成（超时或边缘不稳），不等同于缺失，可在源站直查或稍后重跑。';
  }

    // AI 爬虫可达性（与 /api/seo-check 同口径）：只探测不扣分，灰度后再议入分
    data.aiCrawlerAccess = parseAiCrawlerAccess(data.robotsTxtBody || '');
    if (data.aiCrawlerAccess.blocked.length) {
      data.suggestions.push('robots.txt 整站屏蔽了 AI 抓取器：' + data.aiCrawlerAccess.blocked.join('、') +
        ' —— 这些引擎将无法抓取与引用你的页面（等于退出 AI 信源池）。确认是否有意为之。');
    }
    cache.set(key, { at: Date.now(), data });
    return data;
};

/** 自有站点抓取映射参数（巡检 / 手动体检 / 域名监控统一取用，勿各自硬编码）。
 *  从 PUBLIC_BASE 推导主域 + 本机源站 origin；PUBLIC_BASE 未配置时退回 dellai.xyz。 */
module.exports.selfSiteOverride = function () {
  let domain = 'dellai.xyz';
  try { domain = new URL(process.env.PUBLIC_BASE || 'https://dellai.xyz').hostname.replace(/^www\./, ''); } catch (e) {}
  return { selfDomain: domain, selfOrigin: 'http://127.0.0.1:' + (process.env.PORT || 8080) };
};
