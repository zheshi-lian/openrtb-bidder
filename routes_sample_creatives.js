/* routes_sample_creatives.js —— 示例素材模块：广告主"一键获取示例素材"（2026-10-24 从 server.js 拆出）
 *
 * 定位（拆分口径）：示例素材是给广告主冷启动用的"可用模板"，与竞价/结算主链路低耦合。
 *   抓落地页 og → 生成 banner/native/rewarded 三支；抓不到回落品牌化模板（始终保 3 支）。
 * 安全：crawlLandingMeta 仅 http(s)、禁内网/本机、5s 超时、限体 400KB（SSRF 面）。
 * 行为不变：issueSampleCreatives 单一事实源——server.js 的 auto-starter 仍经
 *   module.exports.issueSampleCreatives 调用同一实现，不复制第二份。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

let app, pool, security;

function _landingHostBlocked(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h.includes(':')) return true; // IPv6 一律拒绝
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (m) {
    const a = +m[1], b = +m[2];
    if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }
  return false;
}
async function crawlLandingMeta(rawUrl) {
  const u = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return { ok: false, error: 'URL 需以 http(s):// 开头' };
  let parsed; try { parsed = new URL(u); } catch (e) { return { ok: false, error: 'URL 不合法' }; }
  if (_landingHostBlocked(parsed.hostname)) return { ok: false, error: '不允许抓取内网/本机地址' };
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timer = ctl ? setTimeout(function () { ctl.abort(); }, 5000) : null;
  try {
    const resp = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AppLinkBot/1.0)' }, signal: ctl ? ctl.signal : undefined });
    if (timer) clearTimeout(timer);
    if (!resp.ok) return { ok: false, error: 'HTTP ' + resp.status };
    let html = await resp.text();
    if (html.length > 400000) html = html.slice(0, 400000);
    const dec = function (s) { return String(s || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"); };
    const metaOf = function (prop) {
      const p = prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m1 = new RegExp('<meta[^>]+(?:property|name)=["\']' + p + '["\'][^>]*content=["\']([^"\']*)["\']', 'i').exec(html);
      if (m1) return m1[1].trim();
      const m2 = new RegExp('<meta[^>]+content=["\']([^"\']*)["\'][^>]*(?:property|name)=["\']' + p + '["\']', 'i').exec(html);
      return m2 ? m2[1].trim() : '';
    };
    const title = metaOf('og:title') || (function () { const m = /<title[^>]*>([^<]*)<\/title>/i.exec(html); return m ? m[1].trim() : ''; })();
    const description = metaOf('og:description') || metaOf('description') || '';
    let image = metaOf('og:image') || metaOf('twitter:image') || '';
    if (image && !/^https?:\/\//i.test(image)) { try { image = new URL(image, u).href; } catch (e) {} }
    const site = metaOf('og:site_name') || '';
    return { ok: true, url: u, title: dec(title).slice(0, 120), description: dec(description).slice(0, 200), image: image, site: dec(site).slice(0, 60) };
  } catch (e) {
    if (timer) clearTimeout(timer);
    return { ok: false, error: (e && e.name === 'AbortError') ? '抓取超时' : String((e && e.message) || e) };
  }
}
// 下载 og 主图到本地 /uploads（内容寻址），让示例素材引用稳定的本地图片而非外链。
async function fetchImageToUploads(imageUrl) {
  const u = String(imageUrl || '').trim();
  if (!/^https?:\/\//i.test(u)) return '';
  const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  const timer = ctl ? setTimeout(function () { ctl.abort(); }, 8000) : null;
  try {
    const resp = await fetch(u, { redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AppLinkBot/1.0)' }, signal: ctl ? ctl.signal : undefined });
    if (timer) clearTimeout(timer);
    if (!resp.ok) return '';
    const ct = String(resp.headers.get('content-type') || '');
    if (!/^image\//i.test(ct)) return '';
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > 8 * 1024 * 1024) return '';
    const ext = (ct.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '') || 'png';
    const dir = path.join(__dirname, 'public', 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    const hash = crypto.createHash('md5').update(buf).digest('hex');
    const fname = 'og_' + hash.slice(0, 16) + '.' + ext;
    fs.writeFileSync(path.join(dir, fname), buf);
    return '/uploads/' + fname;
  } catch (e) { if (timer) clearTimeout(timer); return ''; }
}
async function issueSampleCreatives(advertiser, opts) {
  opts = opts || {};
  const replace = !!opts.replace;
  // 幂等：已有素材则不再重复下发（replace=1 时改为"替换旧示例"）
  const [[cnt]] = await pool.query('SELECT COUNT(*) c FROM creatives WHERE advertiser=?', [advertiser]).catch(() => [[{ c: 0 }]]);
  if (Number(cnt && cnt.c) > 0 && !replace) return { ok: true, already: true, count: 0 };
  if (replace) {
    // 只替换"示例素材"（标题前缀），不动广告主自己上传/生成的素材
    await pool.query("DELETE FROM creatives WHERE advertiser=? AND title LIKE '启动模板·%'", [advertiser]).catch(() => {});
    await pool.query("DELETE FROM creatives WHERE advertiser=? AND title LIKE '示例素材·%'", [advertiser]).catch(() => {});
  }
  let brand = '你的产品', landing = '';
  try {
    const [[p]] = await pool.query('SELECT company, landing_url FROM advertiser_profile WHERE advertiser=?', [advertiser]).catch(() => [[null]]);
    if (p) {
      landing = String(p.landing_url || '').trim();
      let c = String(p.company || '').trim();
      if (!c) { const m = /@([^@.]+)\./.exec(String(advertiser)); c = m ? m[1] : String(advertiser).split('@')[0]; }
      if (c) brand = c;
    }
  } catch (e) {}
  if (opts.url) landing = String(opts.url).trim();
  // 无落地页 → 不下发：示例素材是 HTML 创意，平台自己的建计划校验要求「有可点 CTA」
  // （CTA_NOT_CLICKABLE），而下发没有 <a> 的素材等于让广告主第二天必然撞墙。
  // 这里如实返回 NEED_LANDING，让前端就地补落地页，而不是造一批点了不跳转的假素材。
  if (!/^https?:\/\//i.test(landing)) {
    return { ok: false, code: 'NEED_LANDING', need_landing: true, count: 0, made: 0,
      error: '示例素材需要一个落地页才能参拍：先填写落地页 URL（点击后跳转到哪里），再一键生成' };
  }
  const esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); };
  const b = esc(brand);
  // 所有 HTML 类示例素材统一带可点 CTA（整卡可点）：与 server.js 的 CTA 校验口径一致，
  // 建计划时不再被 CTA_NOT_CLICKABLE 拦下。href 由平台改写为带跟踪的点击地址。
  const lp = esc(landing);
  const wrap = function (inner) {
    return '<a href="' + lp + '" target="_blank" rel="noopener" style="text-decoration:none;color:inherit;display:block">' + inner + '</a>';
  };
  // 抓落地页 og：有真实标题/描述/主图，示例素材就从"空模板"变成"可用素材"
  let meta = null;
  if (landing) { try { const m = await crawlLandingMeta(landing); if (m && m.ok) meta = m; } catch (e) {} }
  const ogLocal = (meta && meta.image) ? await fetchImageToUploads(meta.image) : '';
  const head = (meta && meta.title) ? meta.title : brand;
  const desc = (meta && meta.description) ? meta.description : '限时福利 · 马上体验';
  const rows = [];
  if (ogLocal) {
    rows.push({ title: '示例素材·横幅 ' + brand, format: 'banner', type: 'image',
      content: '<img src="' + ogLocal + '" style="max-width:100%;border-radius:8px">', media: ogLocal, w: 1200, h: 628 });
    rows.push({ title: '示例素材·原生 ' + String(head).slice(0, 20), format: 'native', type: 'html',
      content: wrap('<div style="display:flex;gap:10px;padding:12px;background:#0f172a;border:1px solid #23304d;border-radius:10px;font-family:system-ui">' +
        '<img src="' + ogLocal + '" style="flex:0 0 64px;width:64px;height:64px;object-fit:cover;border-radius:10px">' +
        '<div style="flex:1"><div style="font-size:14px;font-weight:700;color:#e8eefc">' + esc(head) + '</div>' +
        '<div style="font-size:12px;color:#9fb3d9;margin-top:3px">' + esc(desc) + '</div>' +
        '<div style="font-size:12px;color:#7fd1ff;margin-top:5px;font-weight:600">了解更多 →</div></div></div>'), media: ogLocal, w: 1200, h: 628 });
  }
  rows.push({ title: '示例素材·激励视频 ' + brand, format: 'rewarded', type: 'html',
    content: wrap('<div style="padding:18px;background:linear-gradient(160deg,#7c3aed,#4f46e5);color:#fff;border-radius:12px;text-align:center;font-family:system-ui">' +
      '<div style="font-size:18px;font-weight:800">' + esc(head) + '</div>' +
      '<div style="font-size:13px;opacity:.9;margin-top:6px">' + esc(desc) + '</div>' +
      '<div style="margin-top:12px;background:#fbbf24;color:#3b2f0b;font-size:13px;font-weight:700;padding:8px 16px;border-radius:999px;display:inline-block">▶ 立即体验</div></div>'), media: '', w: 320, h: 480 });
  if (!ogLocal) {
    // 抓不到 og 主图 → 回落品牌化纯模板，保证仍是 3 支
    rows.unshift({ title: '启动模板·横幅 ' + brand, format: 'banner', type: 'html',
      content: wrap('<div style="display:flex;align-items:center;gap:10px;padding:10px 12px;background:linear-gradient(90deg,#3b82f6,#6366f1);color:#fff;border-radius:10px;font-family:system-ui"><div style="flex:1"><div style="font-size:15px;font-weight:700">' + b + '</div><div style="font-size:12px;opacity:.9;margin-top:2px">限时福利 · 马上体验</div></div><div style="background:#fff;color:#3b82f6;font-size:12px;font-weight:700;padding:6px 12px;border-radius:999px;white-space:nowrap">立即获取</div></div>'), media: '', w: 320, h: 50 });
    rows.unshift({ title: '启动模板·原生 ' + brand, format: 'native', type: 'html',
      content: wrap('<div style="display:flex;gap:10px;padding:12px;background:#0f172a;border:1px solid #23304d;border-radius:10px;font-family:system-ui"><div style="flex:0 0 56px;height:56px;background:linear-gradient(135deg,#0ea5e9,#22d3ee);border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:22px">✨</div><div style="flex:1"><div style="font-size:14px;font-weight:700;color:#e8eefc">' + b + '</div><div style="font-size:12px;color:#9fb3d9;margin-top:3px">免费体验 · 无需注册 · 立即访问</div><div style="font-size:12px;color:#7fd1ff;margin-top:5px;font-weight:600">了解更多 →</div></div></div>'), media: '', w: 320, h: 180 });
  }
  const _ids = [];
  await Promise.all(rows.map(function (s) {
    return pool.query("INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES (?,0,?,?,?,?,?,?,?,?,'approved')",
      [advertiser, s.format, s.type, s.title, s.content, s.media, landing, s.w, s.h]).then(function (ir) {
        if (ir && ir[0] && ir[0].insertId) _ids.push(ir[0].insertId);   // 2026-11-19 走查：响应补 ids——API 调用方建计划绑素材不用再查一遍
      }).catch(() => {});
  }));
  _ids.sort(function (a, b) { return a - b; });
  const [[cnt2]] = await pool.query('SELECT COUNT(*) c FROM creatives WHERE advertiser=?', [advertiser]).catch(() => [[{ c: rows.length }]]);
  return { ok: true, already: false, count: Number(cnt2 && cnt2.c), made: rows.length, ids: _ids, source: ogLocal ? 'og' : 'template', landing: landing };
}

function mount(c) {
  app = c.app; pool = c.pool; security = c.security;
app.post('/api/advertiser/sample-creatives', security.requireAuth('advertiser'), async (req, res) => {
  try {
    const adv = req.account.s;
    const body = req.body || {};
    const r = await issueSampleCreatives(adv, { replace: !!body.replace, url: body.url });
    await security.logAudit(req, 'advertiser:sample_creatives', adv, 'count=' + r.count + ' replace=' + (!!body.replace) + ' source=' + (r.source || '')).catch(() => {});
    if (r.need_landing) return res.status(400).json({ ok: false, code: 'NEED_LANDING', need_landing: true, error: r.error,
      hint: '示例素材是 HTML 创意，没有落地页就等于点了不跳转（建计划会被 CTA 校验拦下）。先填落地页再生成。',
      save_endpoint: 'PUT /api/advertiser/profile', field: 'landing_url' });
    res.json({ ok: true, count: r.count, already: r.already, made: r.made, ids: r.ids || [], source: r.source,
      message: r.already ? '你已有素材，无需重复获取（可点「重新生成/替换」覆盖旧示例）'
        : ('已下发 ' + (r.made || r.count) + ' 支示例素材' + (r.source === 'og' ? '（已按落地页真实标题/主图生成）' : '') + '，可直接绑定计划参拍') });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
// 落地页 meta 预取（供素材库"先看会抓到什么"）：只读、禁内网、5s 超时。
app.get('/api/advertiser/landing-meta', security.requireAuth('admin', 'advertiser'), async (req, res) => {
  try {
    const url = String(req.query.url || '').trim();
    if (!url) return res.status(400).json({ error: 'url required' });
    res.json(await crawlLandingMeta(url));
  } catch (e) { res.status(500).json({ error: e.message }); }
});
}

module.exports = { mount, issueSampleCreatives, crawlLandingMeta };
