'use strict';
/**
 * 批量创意生产流水线（任务容器）
 * ---------------------------------------------------------------
 * 目标：把"一次性生成几条文案"升级为可复用、可追踪的生产任务：
 *   ① 新建任务（垂类 / 目标 / 产品 / 落地页 / 数量 / 角度）
 *   ② 结构化批量生成（垂类模板 × 角度 × 钩子，含合规预审）
 *   ③ 批量配图（有文生图模型走模型；没有则用确定性 SVG 海报兜底）
 *   ④ 一键入库（approved，立即可投放）
 *   ⑤ 一键建计划（前端复用 /api/campaign + /api/campaign/:id/creatives，服务端只记录结果）
 *
 * 为什么单独成文件：server.js 已 700KB+，且 routes_creative_auto.js 承担了查询型生成能力；
 * 任务容器是"有状态 + 有写库"的另一类职责，分开便于回归。
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

module.exports = function register(ctx) {
  const { app, pool, security, aiGrowth, creativeAuto } = ctx || {};
  if (!app || !pool || !security || !aiGrowth) {
    throw new Error('[routes_creative_batch] missing ctx: app/pool/security/aiGrowth');
  }

  let tableReady = false;
  async function ensureTable() {
    if (tableReady) return;
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS creative_task (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        advertiser VARCHAR(128) NOT NULL,
        name VARCHAR(190) NOT NULL,
        goal VARCHAR(32) DEFAULT '',
        vertical VARCHAR(32) DEFAULT '',
        product VARCHAR(512) DEFAULT '',
        landing_url VARCHAR(512) DEFAULT '',
        status VARCHAR(24) DEFAULT 'draft',
        config LONGTEXT NULL,
        items LONGTEXT NULL,
        creative_ids LONGTEXT NULL,
        campaign_ids LONGTEXT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_ct_adv (advertiser)
      )`).catch(function () {});
      tableReady = true;
    } catch (e) {
      console.error('[creative_task] ensureTable', e.message);
      tableReady = true;
    }
  }
  ensureTable();

  function advOf(req) {
    if (req.account && req.account.t === 'advertiser') return req.account.s;
    return String((req.body && req.body.advertiser) || (req.query && req.query.advertiser) || '');
  }

  // ── 创意语料库（2026-10-25 对标 ad-creative 技能 Grounded Inputs）──────────
  // 技能核心论断：AI 生成广告失败多败在"输入没根据"而不是"输出质量"——
  //   赢家素材带已验证的钩子/结构，评论/评价带买家原话（痛点、异议、意外好评）。
  // 三类输入：winning_ad（可从本平台素材表现自动收割）/ review / comment（人工录入）。
  // 用法：生成时按角度关键词匹配采样挂到每条创意上（grounded_from），没有语料不硬编。
  let groundReady = false;
  async function ensureGroundTable() {
    if (groundReady) return;
    try {
      await pool.query(`CREATE TABLE IF NOT EXISTS creative_ground_input (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        advertiser VARCHAR(128) NOT NULL,
        kind VARCHAR(16) NOT NULL DEFAULT 'comment',
        title VARCHAR(190) DEFAULT '',
        content TEXT,
        source_url VARCHAR(512) DEFAULT '',
        meta_json TEXT NULL,
        status VARCHAR(16) DEFAULT 'active',
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_cgi_adv (advertiser, kind, status))`).catch(function () {});
      groundReady = true;
    } catch (e) {
      console.error('[creative_ground_input] ensureTable', e.message);
      groundReady = true;
    }
  }
  const GROUND_KINDS = ['winning_ad', 'review', 'comment'];
  function groundSnippet(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; }

  // ── 语料录入防刷（2026-10-25 走查整改 §9.4）──
  // 写接口按「广告主 + IP」双维度限频：正常使用一天也就录入十几条；
  // 被盗号/脚本刷语料会污染生成输入（attachGrounding 按关键词采样挂到每条创意上）。
  const groundBuckets = new Map();
  function groundRateOk(key, max, windowMs) {
    const now = Date.now();
    let b = groundBuckets.get(key);
    if (!b || b.reset <= now) { b = { n: 0, reset: now + windowMs }; groundBuckets.set(key, b); }
    if (groundBuckets.size > 5000) {
      for (const [k, v] of groundBuckets) if (v.reset <= now) groundBuckets.delete(k);
    }
    b.n += 1;
    return b.n <= max;
  }
  function groundIp(req) {
    return String((req.headers && req.headers['x-forwarded-for']) || req.ip || '')
      .split(',')[0].trim().slice(0, 64) || 'unknown';
  }

  async function groundList(adv, limit) {
    const [rows] = await pool.query(
      "SELECT id, kind, title, content, source_url, meta_json, created_at FROM creative_ground_input WHERE advertiser=? AND status='active' ORDER BY id DESC LIMIT ?",
      [adv, Math.min(200, Math.max(1, Number(limit) || 50))]);
    return (rows || []).map(function (r) {
      return Object.assign({}, r, { meta: parseJson(r.meta_json, null), meta_json: undefined });
    });
  }

  // 把语料挂到生成条目上：优先按「角度/垂类关键词在语料文本里出现」匹配，否则按类轮转兜底。
  // 纪律：只标注出处，不改写文案——改写属于下游 LLM 环节（regen-winners），这里不越权。
  async function attachGrounding(adv, items) {
    let corpus = [];
    try { corpus = await groundList(adv, 50); } catch (e) { corpus = []; }
    if (!corpus.length || !items.length) return { corpus: 0, attached: 0 };
    const byKind = { winning_ad: [], review: [], comment: [] };
    corpus.forEach(function (g) { (byKind[g.kind] || (byKind[g.kind] = [])).push(g); });
    // 赢家素材优先（已验证的钩子），其次评论（异议最值钱），再次评价
    const pool2 = [].concat(byKind.winning_ad || [], byKind.comment || [], byKind.review || []);
    let attached = 0, rr = 0;
    items.forEach(function (it) {
      const hay = ((it.angle_label || it.angle || '') + '|' + (it.hook_label || '') + '|' + String(it.title || '')).toLowerCase();
      const hit = pool2.find(function (g) {
        const text = ((g.title || '') + ' ' + (g.content || '')).toLowerCase();
        return text && hay.split('|').some(function (k) { return k && k.length >= 2 && text.indexOf(k) >= 0; });
      });
      const g = hit || pool2[(rr++) % pool2.length];
      if (!g) return;
      it.grounded_from = { id: g.id, kind: g.kind, title: g.title || '', snippet: groundSnippet(g.content, 80) };
      attached++;
    });
    return { corpus: corpus.length, attached: attached };
  }

  // ── 语料库 CRUD ──
  app.get('/api/advertiser/ground-inputs', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureGroundTable();
    const adv = advOf(req);
    try {
      const rows = await groundList(adv, 200);
      res.json({ ok: true, advertiser: adv, rows: rows,
        counts: {
          winning_ad: rows.filter(function (r) { return r.kind === 'winning_ad'; }).length,
          review: rows.filter(function (r) { return r.kind === 'review'; }).length,
          comment: rows.filter(function (r) { return r.kind === 'comment'; }).length,
        } });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/advertiser/ground-inputs', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureGroundTable();
    const adv = advOf(req);
    const ip = groundIp(req);
    // 双维度限频：单广告主 20 条/10 分钟、单 IP 60 条/10 分钟（管理员代多账号录入也够用）
    if (!groundRateOk('adv:' + adv, 20, 10 * 60 * 1000) || !groundRateOk('ip:' + ip, 60, 10 * 60 * 1000)) {
      return res.status(429).json({ error: '录入过于频繁（20 条/10 分钟），稍后再试；批量导入请联系运营' });
    }
    const b = req.body || {};
    const kind = GROUND_KINDS.indexOf(b.kind) >= 0 ? b.kind : 'comment';
    const content = String(b.content || '').trim();
    if (!content) return res.status(400).json({ error: 'content 必填（评论/评价贴原文，赢家素材贴钩子与文案）' });
    try {
      const [r] = await pool.query(
        'INSERT INTO creative_ground_input (advertiser,kind,title,content,source_url,meta_json) VALUES (?,?,?,?,?,?)',
        [adv, kind, String(b.title || '').trim().slice(0, 190), content.slice(0, 4000),
          String(b.source_url || '').trim().slice(0, 500), JSON.stringify({ ip: ip })]);
      await security.logAudit(req, 'ground_input:create', '#' + r.insertId, kind + ' ip=' + ip).catch(function () {});
      res.json({ ok: true, id: r.insertId,
        hint: '评论里的异议（"但它对 X 有用吗？"）往往是最值钱的输入——直接变成 FAQ 卡或异议处理素材的钩子' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.delete('/api/advertiser/ground-inputs/:id', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureGroundTable();
    const adv = advOf(req);
    try {
      const [r] = await pool.query('UPDATE creative_ground_input SET status=? WHERE id=? AND advertiser=?', ['archived', req.params.id, adv]);
      if (!r.affectedRows) return res.status(404).json({ error: 'not found' });
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 赢家素材自动收割（ad-creative 技能：inputs/winning-ads 要随投放滚动更新）──
  // 口径：本广告主近 90 天有量的素材里 CTR 前若干名（曝光 ≥500），原样入库为 winning_ad；
  // 幂等：source_url 记 creative:ID，重复收割自动跳过已入库的。
  app.post('/api/advertiser/ground-inputs/harvest', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureGroundTable();
    const adv = advOf(req);
    const top = Math.max(1, Math.min(20, Number((req.body || {}).top) || 5));
    try {
      const [rows] = await pool.query(
        `SELECT id, title, content, impressions, clicks,
                (clicks / GREATEST(impressions,1)) AS ctr
           FROM creatives WHERE advertiser=? AND creative_status='approved' AND impressions >= 500
           ORDER BY ctr DESC LIMIT ?`, [adv, top]);
      let created = 0, skipped = 0;
      for (const c of (rows || [])) {
        const src = 'creative:' + c.id;
        const [[dup]] = await pool.query('SELECT id FROM creative_ground_input WHERE advertiser=? AND source_url=? AND status=?', [adv, src, 'active']);
        if (dup) { skipped++; continue; }
        const hook = groundSnippet((c.title || '') + '。' + (c.content || '').replace(/<[^>]+>/g, ' '), 300);
        await pool.query(
          'INSERT INTO creative_ground_input (advertiser,kind,title,content,source_url,meta_json) VALUES (?,?,?,?,?,?)',
          [adv, 'winning_ad', String(c.title || '').slice(0, 190), hook, src,
            JSON.stringify({ creative_id: c.id, impressions: Number(c.impressions) || 0, clicks: Number(c.clicks) || 0, ctr: +(Number(c.ctr) * 100 || 0).toFixed(2) })]);
        created++;
      }
      res.json({ ok: true, created: created, skipped: skipped,
        candidates: (rows || []).length,
        note: created ? '已入库为 winning_ad 语料，下次生成会优先沿用这些已验证钩子' : (skipped ? '候选都已入库，无需重复收割' : '没有曝光 ≥500 的素材可收割——先投放积累，或手工录入评论/评价') });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  function parseJson(s, dflt) {
    try { return s ? JSON.parse(s) : dflt; } catch (e) { return dflt; }
  }
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  // ── 确定性海报：没有文生图模型时，也能给每条创意配一张可用的图 ──
  // 说明：用 SVG（浏览器原生可渲染、体积极小、无需额外依赖），落到 /uploads 后作为 media_url。
  const PALETTES = {
    mystic_star:   { bg1: '#1a0b3d', bg2: '#3b1470', accent: '#fbbf24', text: '#ffffff', deco: 'stars' },
    minimal_line:  { bg1: '#f8fafc', bg2: '#e2e8f0', accent: '#0f172a', text: '#0f172a', deco: 'lines' },
    cyber_mystic:  { bg1: '#07121f', bg2: '#0b2a3a', accent: '#22d3ee', text: '#e6f7ff', deco: 'grid' },
    warm_glow:     { bg1: '#2a1210', bg2: '#5b2418', accent: '#fbbf24', text: '#fff7ed', deco: 'glow' },
    film_grain:    { bg1: '#1f1a17', bg2: '#3a2f28', accent: '#e7c9a9', text: '#f5efe6', deco: 'lines' },
    deep_gold:     { bg1: '#0b1220', bg2: '#1c2a44', accent: '#e8b53a', text: '#f8fafc', deco: 'bars' },
    data_grid:     { bg1: '#08131f', bg2: '#0f2740', accent: '#38bdf8', text: '#e2f2ff', deco: 'grid' },
    clean_gradient:{ bg1: '#0f172a', bg2: '#1e3a8a', accent: '#60a5fa', text: '#f8fafc', deco: 'glow' },
    vivid_arcade:  { bg1: '#2b0b3f', bg2: '#7c1d6f', accent: '#f472b6', text: '#ffffff', deco: 'stars' },
    studio_clean:  { bg1: '#f1f5f9', bg2: '#e2e8f0', accent: '#0f172a', text: '#0f172a', deco: 'lines' },
  };
  function paletteFor(style) {
    if (PALETTES[style]) return PALETTES[style];
    const keys = Object.keys(PALETTES);
    let h = 0;
    for (let i = 0; i < String(style || '').length; i++) h = (h * 31 + String(style).charCodeAt(i)) >>> 0;
    return PALETTES[keys[h % keys.length]];
  }
  function wrapText(s, n, maxLines) {
    const out = [];
    let cur = '';
    for (const ch of String(s || '')) {
      if (ch === '\n') { if (cur) out.push(cur); cur = ''; continue; }
      cur += ch;
      if (cur.length >= n) { out.push(cur); cur = ''; }
    }
    if (cur) out.push(cur);
    return out.slice(0, maxLines || 3);
  }
  function makePoster(item) {
    const p = paletteFor(String((item && item.style) || 'mystic_star'));
    const title = String((item && item.title) || '');
    const sub = String((item && (item.subtitle || item.body)) || '');
    const cta = String((item && item.cta) || '了解更多');
    const tl = wrapText(title, 13, 3);
    const sl = wrapText(sub, 19, 3);
    let deco = '';
    if (p.deco === 'stars') {
      let stars = '';
      for (let i = 0; i < 46; i++) {
        const x = (i * 79) % 1080, y = (i * 149) % 1350, r = ((i % 3) + 1) * 1.3;
        stars += '<circle cx="' + x + '" cy="' + y + '" r="' + r + '" fill="' + p.accent + '" opacity="' + (0.18 + (i % 5) * 0.12).toFixed(2) + '"/>';
      }
      deco = stars + '<circle cx="540" cy="360" r="170" fill="none" stroke="' + p.accent + '" stroke-width="3" opacity=".55"/>';
    } else if (p.deco === 'lines') {
      deco = '<path d="M90 1080 L990 1080" stroke="' + p.accent + '" stroke-width="2" opacity=".3"/>' +
             '<path d="M90 1110 L640 1110" stroke="' + p.accent + '" stroke-width="2" opacity=".18"/>' +
             '<circle cx="540" cy="360" r="150" fill="none" stroke="' + p.accent + '" stroke-width="2" opacity=".28"/>';
    } else if (p.deco === 'grid') {
      let g = '';
      for (let i = 1; i < 8; i++) g += '<path d="M' + (i * 135) + ' 0 L' + (i * 135) + ' 1350" stroke="' + p.accent + '" stroke-width="1" opacity=".10"/>';
      for (let j = 1; j < 10; j++) g += '<path d="M0 ' + (j * 135) + ' L1080 ' + (j * 135) + '" stroke="' + p.accent + '" stroke-width="1" opacity=".08"/>';
      deco = g + '<circle cx="540" cy="360" r="170" fill="none" stroke="' + p.accent + '" stroke-width="2" opacity=".5"/>';
    } else if (p.deco === 'bars') {
      let b = '';
      const hs = [120, 210, 170, 300, 250, 380];
      for (let i = 0; i < hs.length; i++) {
        b += '<rect x="' + (180 + i * 120) + '" y="' + (520 - hs[i]) + '" width="64" height="' + hs[i] + '" rx="12" fill="' + p.accent + '" opacity="' + (0.28 + i * 0.1).toFixed(2) + '"/>';
      }
      deco = b;
    } else {
      deco = '<circle cx="540" cy="360" r="190" fill="' + p.accent + '" opacity=".14"/>';
    }
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">' +
      '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">' +
      '<stop offset="0" stop-color="' + p.bg1 + '"/><stop offset="1" stop-color="' + p.bg2 + '"/></linearGradient></defs>' +
      '<rect width="1080" height="1350" fill="url(#bg)"/>' + deco +
      tl.map(function (l, i) {
        return '<text x="540" y="' + (700 + i * 76) + '" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="60" font-weight="700" fill="' + p.text + '">' + escHtml(l) + '</text>';
      }).join('') +
      sl.map(function (l, i) {
        return '<text x="540" y="' + (925 + i * 42) + '" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="30" fill="' + p.text + '" opacity=".78">' + escHtml(l) + '</text>';
      }).join('') +
      '<rect x="330" y="1140" width="420" height="90" rx="45" fill="' + p.accent + '"/>' +
      '<text x="540" y="1198" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="34" font-weight="700" fill="' + (p.deco === 'lines' ? '#ffffff' : '#141024') + '">' + escHtml(cta) + '</text>' +
      '</svg>';
    try {
      const dir = path.join(__dirname, 'public', 'uploads');
      fs.mkdirSync(dir, { recursive: true });
      const hash = crypto.createHash('md5').update(svg, 'utf8').digest('hex').slice(0, 16);
      const fname = 'poster_' + hash + '.svg';
      fs.writeFileSync(path.join(dir, fname), svg, 'utf8');
      return '/uploads/' + fname;
    } catch (e) { return ''; }
  }

  // CTA 必须是真链接：<span> 样式的按钮点了没反应 → 点击不计数、不跳落地页，CTR 恒为 0、
  // 归因与优化拿不到数据。落地页为空时才退回 <span>（此时 SDK 仍会记一次点击，只是无处可跳）。
  function ctaHtml(cta, landing) {
    const c = escHtml(cta || '了解更多');
    const style = 'background:#3b82f6;color:#fff;padding:7px 16px;border-radius:999px;font-size:12.5px;font-weight:600;text-decoration:none;display:inline-block';
    const u = String(landing || '').trim();
    if (!u) return '<span style="' + style + '">' + c + '</span>';
    return '<a href="' + escHtml(u) + '" target="_blank" rel="noopener" style="' + style + '">' + c + '</a>';
  }

  function buildContent(item, img, landing) {
    const t = escHtml(item.title || '');
    const s = escHtml(item.subtitle || item.body || '');
    const c = ctaHtml(item.cta || '了解更多', landing);
    if (img) {
      return '<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:360px;border-radius:14px;overflow:hidden;background:#0f172a;color:#e8eefc;box-shadow:0 8px 28px rgba(0,0,0,.25)">' +
        '<img src="' + img + '" style="width:100%;display:block" alt="">' +
        '<div style="padding:14px 16px 16px">' +
        '<div style="font-weight:800;font-size:16px;line-height:1.45">' + t + '</div>' +
        (s ? '<div style="color:#9fb3d9;font-size:12.5px;margin-top:5px;line-height:1.6">' + s + '</div>' : '') +
        '<div style="margin-top:10px">' + c + '</div>' +
        '</div></div>';
    }
    return '<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:360px;padding:16px;border-radius:14px;background:linear-gradient(160deg,#16203a,#0f172a);color:#e8eefc">' +
      '<div style="font-weight:800;font-size:16px;line-height:1.45">' + t + '</div>' +
      (s ? '<div style="color:#9fb3d9;font-size:12.5px;margin-top:5px;line-height:1.6">' + s + '</div>' : '') +
      '<div style="margin-top:10px">' + c + '</div>' +
      '</div>';
  }

  // ── 垂类模板清单 ──
  app.get('/api/advertiser/creative-task/verticals', security.requireAuth('admin', 'advertiser'), function (req, res) {
    res.json({ ok: true, verticals: aiGrowth.listVerticals(), hooks: aiGrowth.HOOKS });
  });

  // ── 新建任务 ──
  app.post('/api/advertiser/creative-task', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const b = req.body || {};
    const adv = advOf(req);
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: '任务名必填' });
    if (name.length > 180) return res.status(400).json({ error: '任务名过长（≤180）' });
    const config = {
      goal: String(b.goal || '').trim(),
      vertical: String(b.vertical || 'astrology').trim(),
      product: String(b.product || '').trim().slice(0, 300),
      brand: String(b.brand || '').trim().slice(0, 120),
      landing_url: String(b.landing_url || '').trim().slice(0, 500),
      angles: Array.isArray(b.angles) ? b.angles.map(String).slice(0, 12) : [],
      hooks: Array.isArray(b.hooks) ? b.hooks.map(String).slice(0, 12) : [],
      formats: (b.formats && typeof b.formats === 'object') ? {
        native: Math.max(0, Math.min(50, Number(b.formats.native) || 0)),
        banner: Math.max(0, Math.min(50, Number(b.formats.banner) || 0)),
        rewarded: Math.max(0, Math.min(50, Number(b.formats.rewarded) || 0)),
      } : null,
    };
    const _fmtSum = config.formats ? (config.formats.native + config.formats.banner + config.formats.rewarded) : 0;
    config.count = Math.max(1, Math.min(50, _fmtSum || Number(b.count) || 12));
    try {
      const [r] = await pool.query(
        'INSERT INTO creative_task (advertiser,name,goal,vertical,product,landing_url,status,config) VALUES (?,?,?,?,?,?,?,?)',
        [adv, name, config.goal, config.vertical, config.product, config.landing_url, 'draft', JSON.stringify(config)]);
      await security.logAudit(req, 'creative_task:create', 'task#' + r.insertId, config.vertical).catch(function () {});
      res.json({ ok: true, id: r.insertId, task: Object.assign({ id: r.insertId, name: name, status: 'draft' }, config) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 任务列表 ──
  app.get('/api/advertiser/creative-task', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const adv = advOf(req);
    try {
      const [rows] = await pool.query(
        'SELECT id,name,goal,vertical,product,landing_url,status,config,items,creative_ids,campaign_ids,created_at,updated_at FROM creative_task WHERE advertiser=? ORDER BY id DESC LIMIT 50',
        [adv]);
      res.json({
        ok: true,
        tasks: rows.map(function (r) {
          return Object.assign({}, r, {
            config: parseJson(r.config, {}),
            item_count: parseJson(r.items, []).length,
            creative_count: parseJson(r.creative_ids, []).length,
            campaign_count: parseJson(r.campaign_ids, []).length,
            items: undefined, creative_ids: undefined, campaign_ids: undefined,
          });
        }),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 任务详情 ──
  app.get('/api/advertiser/creative-task/:id', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const adv = advOf(req);
    try {
      const [[t]] = await pool.query('SELECT * FROM creative_task WHERE id=? AND advertiser=?', [req.params.id, adv]);
      if (!t) return res.status(404).json({ error: '任务不存在' });
      res.json({
        ok: true,
        task: Object.assign({}, t, {
          config: parseJson(t.config, {}),
          items: parseJson(t.items, []),
          creative_ids: parseJson(t.creative_ids, []),
          campaign_ids: parseJson(t.campaign_ids, []),
        }),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 结构化批量生成 ──
  app.post('/api/advertiser/creative-task/:id/generate', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const adv = advOf(req);
    try {
      const [[t]] = await pool.query('SELECT * FROM creative_task WHERE id=? AND advertiser=?', [req.params.id, adv]);
      if (!t) return res.status(404).json({ error: '任务不存在' });
      const cfg = Object.assign(parseJson(t.config, {}), req.body || {});
      if (cfg.count != null) cfg.count = Math.max(1, Math.min(50, Number(cfg.count) || 12));
      const items = aiGrowth.buildBatchPlan(cfg);
      // 语料出处（grounded inputs）：有语料库时给每条创意挂 grounded_from——
      // 每个概念可溯源（哪条赢家素材/哪条评论），没有语料就不挂，不硬编。
      let grounding = { corpus: 0, attached: 0 };
      try { grounding = await attachGrounding(adv, items); } catch (e) {}
      await pool.query("UPDATE creative_task SET items=?, status='generated', config=?, updated_at=NOW() WHERE id=?",
        [JSON.stringify(items), JSON.stringify(cfg), t.id]);
      const passed = items.filter(function (x) { return x.compliance && x.compliance.passed; }).length;
      res.json({ ok: true, count: items.length, passed: passed, blocked: items.length - passed, items: items,
        grounding: grounding,
        grounding_note: grounding.corpus
          ? ('已挂语料出处 ' + grounding.attached + '/' + items.length + ' 条（语料 ' + grounding.corpus + ' 条：赢家钩子优先，评论异议次之）')
          : '语料库为空——本批创意没有可溯源输入。建议先收割赢家素材 / 录入评论评价，产出会更贴你的买家语言' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 批量配图（模型优先，确定性海报兜底）──
  app.post('/api/advertiser/creative-task/:id/images', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const adv = advOf(req);
    try {
      const [[t]] = await pool.query('SELECT * FROM creative_task WHERE id=? AND advertiser=?', [req.params.id, adv]);
      if (!t) return res.status(404).json({ error: '任务不存在' });
      const items = parseJson(t.items, []);
      if (!items.length) return res.status(400).json({ error: '请先生成文案（第 2 步）' });
      const want = Array.isArray((req.body || {}).ids) ? req.body.ids.map(String) : items.map(function (i) { return i.id; });
      const styleOverride = String((req.body || {}).style || '');
      let modelReady = false;
      try {
        const cfg = await creativeAuto.getGenConfig();
        modelReady = !!(cfg && cfg.image && cfg.image.configured && cfg.image.hasKey);
      } catch (e) {}
      const results = [];
      for (const it of items) {
        if (want.indexOf(String(it.id)) < 0) continue;
        const item = Object.assign({}, it);
        if (styleOverride) item.style = styleOverride;
        let url = '', source = '';
        if (modelReady) {
          try {
            const r = await creativeAuto.generateImage(item.image_prompt || item.title || '', { size: '1024x1024' });
            if (r && r.ok && r.url) { url = r.url; source = 'model'; }
          } catch (e) {}
        }
        if (!url) { url = makePoster(item); source = 'poster'; }
        it.image_url = url;
        it.image_source = source;
        it.image_style = item.style;
        it.image_w = 1080;
        it.image_h = 1350;
        results.push({ id: it.id, url: url, source: source, style: item.style });
      }
      await pool.query("UPDATE creative_task SET items=?, status='imaged', updated_at=NOW() WHERE id=?", [JSON.stringify(items), t.id]);
      res.json({ ok: true, model: modelReady, engine: modelReady ? 'model' : 'poster', images: results });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 一键入库（approved，立即可投放）──
  app.post('/api/advertiser/creative-task/:id/ingest', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const adv = advOf(req);
    try {
      const [[t]] = await pool.query('SELECT * FROM creative_task WHERE id=? AND advertiser=?', [req.params.id, adv]);
      if (!t) return res.status(404).json({ error: '任务不存在' });
      const items = parseJson(t.items, []);
      if (!items.length) return res.status(400).json({ error: '请先生成文案（第 2 步）' });
      const want = Array.isArray((req.body || {}).ids) ? req.body.ids.map(String) : items.map(function (i) { return i.id; });
      const force = !!(req.body || {}).force;   // 重复点击「入库」默认跳过已入库项，避免素材库重复膨胀
      const out = [], errs = [];
      for (const it of items) {
        if (want.indexOf(String(it.id)) < 0) continue;
        if (!it.title) { errs.push(it.id + ': 缺标题'); continue; }
        if (it.creative_id && !force) {
          out.push({ item_id: it.id, creative_id: it.creative_id, format: it.format, existed: true });
          continue;
        }
        const img = it.image_url || '';
        const fmt = ['banner', 'native', 'rewarded', 'playable', 'interactive'].indexOf(it.format) >= 0 ? it.format : 'native';
        const landing = it.landing_url || t.landing_url || '';
        const content = buildContent(it, img, landing);
        try {
          const [r] = await pool.query(
            "INSERT INTO creatives (advertiser,campaign_id,format,type,title,content,media_url,landing_url,width,height,creative_status) VALUES (?,0,?,?,?,?,?,?,?,?,'approved')",
            [adv, fmt, img ? 'image' : 'html', String(it.title).slice(0, 190), content, img,
              it.landing_url || t.landing_url || '', Number(it.image_w) || 0, Number(it.image_h) || 0]);
          out.push({ item_id: it.id, creative_id: r.insertId, format: fmt });
          it.creative_id = r.insertId;
        } catch (e) { errs.push(it.id + ': ' + e.message); }
      }
      const prev = parseJson(t.creative_ids, []);
      const all = prev.slice();
      out.forEach(function (o) { if (all.indexOf(o.creative_id) < 0) all.push(o.creative_id); });
      await pool.query("UPDATE creative_task SET items=?, creative_ids=?, status='ingested', updated_at=NOW() WHERE id=?",
        [JSON.stringify(items), JSON.stringify(all), t.id]);
      await security.logAudit(req, 'creative_task:ingest', 'task#' + t.id, 'created=' + out.length).catch(function () {});
      res.json({ ok: true, created: out.filter(function (o) { return !o.existed; }).length, items: out, errors: errs, creative_ids: all });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 记录已建计划（前端调用 /api/campaign 成功后回写）──
  app.post('/api/advertiser/creative-task/:id/launched', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const adv = advOf(req);
    const ids = Array.isArray((req.body || {}).campaign_ids)
      ? req.body.campaign_ids.map(Number).filter(function (x) { return x > 0; }) : [];
    try {
      await pool.query("UPDATE creative_task SET campaign_ids=?, status='launched', updated_at=NOW() WHERE id=? AND advertiser=?",
        [JSON.stringify(ids), req.params.id, adv]);
      await security.logAudit(req, 'creative_task:launch', 'task#' + req.params.id, 'campaigns=' + ids.join(',')).catch(function () {});
      res.json({ ok: true, campaign_ids: ids });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 无模型时的模板海报（供「创意自动化 → 文生图」降级使用）──
  app.post('/api/creative-auto/poster', security.requireAuth('admin', 'advertiser'), function (req, res) {
    const b = req.body || {};
    const url = makePoster({ title: b.title || '你的标题', subtitle: b.subtitle || '', cta: b.cta || '了解更多', style: b.style || 'clean_gradient' });
    if (!url) return res.status(500).json({ error: '海报生成失败' });
    res.json({ ok: true, url: url, width: 1080, height: 1350, engine: 'svg', fallback: true });
  });
};
