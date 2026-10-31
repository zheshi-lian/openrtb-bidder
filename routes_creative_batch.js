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
  // 语料类型：前三类是"外部声音"（靠导入），后三类是"平台自有事实"（靠自动采集）。
  // 为什么要分：靠人一条条粘贴评论是不可行的流程（客户不会做，也没有来源）；
  // 平台自己就握有素材表现、转化事件、落地页这些已发生的事实 —— 它们才是默认语料。
  const GROUND_KINDS = ['winning_ad', 'review', 'comment', 'perf_fact', 'conv_fact', 'landing_fact'];
  const GROUND_KIND_LABEL = {
    winning_ad: '赢家素材', review: '用户评价', comment: '广告评论',
    perf_fact: '投放表现事实', conv_fact: '转化事实', landing_fact: '落地页',
  };
  // 哪些类型允许人工录入（事实类只能由平台从库里采集，手填就是编数据）
  const GROUND_MANUAL_KINDS = ['winning_ad', 'review', 'comment'];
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
        counts: (function () {
          const c = {};
          GROUND_KINDS.forEach(function (k) { c[k] = rows.filter(function (r) { return r.kind === k; }).length; });
          c.total = rows.length;
          return c;
        })(),
        kind_label: GROUND_KIND_LABEL,
        manual_kinds: GROUND_MANUAL_KINDS,
      });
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
    // 事实类（perf/conv/landing）只能由平台从库里采集：手填就是编数据，一律拒。
    if (b.kind && GROUND_MANUAL_KINDS.indexOf(String(b.kind)) < 0) {
      return res.status(400).json({ error: '该类型不支持手工录入（事实类由自动采集生成，避免手编数据）', manual_kinds: GROUND_MANUAL_KINDS });
    }
    const kind = GROUND_MANUAL_KINDS.indexOf(b.kind) >= 0 ? b.kind : 'comment';
    const content = String(b.content || '').trim();
    if (!content) return res.status(400).json({ error: 'content 必填（评论/评价贴原文，赢家素材贴钩子与文案）；一次要导很多条请用批量导入' });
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

  // 语料去重：同一 source_url 只入库一次（重复采集/重复导入都靠它）
  async function groundInsert(adv, kind, title, content, sourceUrl, meta) {
    const src = String(sourceUrl || '').slice(0, 500);
    try {
      const [[dup]] = await pool.query('SELECT id FROM creative_ground_input WHERE advertiser=? AND source_url=? AND status=?', [adv, src, 'active']);
      if (dup) return { ok: true, dup: true };
      const [r] = await pool.query(
        'INSERT INTO creative_ground_input (advertiser,kind,title,content,source_url,meta_json) VALUES (?,?,?,?,?,?)',
        [adv, kind, String(title || '').slice(0, 190), String(content || '').slice(0, 4000), src, JSON.stringify(meta || {})]);
      return { ok: true, id: r.insertId };
    } catch (e) { return { ok: false, error: e.message }; }
  }
  async function safeQuery(sql, params) {
    try { const [rows] = await pool.query(sql, params); return rows || []; }
    catch (e) { return []; }   // 表/列缺失不该让采集整条失败
  }

  // ── 自动采集（2026-10-26 重做）─────────────────────────────────────
  // 原实现只收割"曝光 ≥500 的赢家素材"：新客户 / 小客户永远 0 条，面板常年空着，
  // 流程看着有、实际用不起来 —— 用户原话"粘贴流程完全无用"。
  // 现在一次采集四类【平台自有事实】（门槛可配，默认 50 曝光），并如实回报每类来源表。
  // 纪律：只陈述已发生的事实并标注来源表，不做任何推断、不给"提升 X%"。
  app.post('/api/advertiser/ground-inputs/harvest', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureGroundTable();
    const adv = advOf(req);
    const b = req.body || {};
    const top = Math.max(1, Math.min(20, Number(b.top) || 5));
    const minImps = Math.max(0, Math.min(100000, Number(b.min_impressions) === 0 ? 0 : (Number(b.min_impressions) || 50)));
    const out = { winning_ad: 0, perf_fact: 0, conv_fact: 0, landing_fact: 0 };
    const cand = { winning_ad: 0, perf_fact: 0, conv_fact: 0, landing_fact: 0 };
    const errors = [];

    // ① 赢家素材：CTR 前 N（曝光达门槛的已审素材）
    const winners = await safeQuery(
      `SELECT id, title, content, impressions, clicks, conversions,
              (clicks / GREATEST(impressions,1)) AS ctr
         FROM creatives WHERE advertiser=? AND creative_status='approved' AND impressions >= ?
         ORDER BY ctr DESC LIMIT ?`, [adv, minImps, top]);
    cand.winning_ad = winners.length;
    for (const c of winners) {
      const hook = groundSnippet((c.title || '') + '。' + String(c.content || '').replace(/<[^>]+>/g, ' '), 300);
      const r = await groundInsert(adv, 'winning_ad', String(c.title || ('素材 #' + c.id)), hook, 'creative:' + c.id,
        { creative_id: c.id, impressions: Number(c.impressions) || 0, clicks: Number(c.clicks) || 0,
          ctr_pct: +(Number(c.ctr) * 100 || 0).toFixed(2), source_table: 'creatives' });
      if (r.ok && !r.dup) out.winning_ad++; else if (!r.ok) errors.push('winning_ad:' + r.error);
    }

    // ② 表现事实：素材库整体量级（按天幂等，天天采集也只有一条）
    const agg = await safeQuery(
      `SELECT COUNT(*) n, COALESCE(SUM(impressions),0) imps, COALESCE(SUM(clicks),0) clicks, COALESCE(SUM(conversions),0) convs
         FROM creatives WHERE advertiser=?`, [adv]);
    const a = agg[0] || {};
    const imps = Number(a.imps) || 0, clicks = Number(a.clicks) || 0, convs = Number(a.convs) || 0;
    cand.perf_fact = imps > 0 ? 1 : 0;
    if (imps > 0) {
      const day = new Date().toISOString().slice(0, 10);
      const r = await groundInsert(adv, 'perf_fact', '素材库整体表现（' + day + '）',
        '素材 ' + (Number(a.n) || 0) + ' 支 · 累计曝光 ' + imps + ' · 点击 ' + clicks + ' · 转化 ' + convs
        + ' · 整体 CTR ' + (imps ? (clicks / imps * 100).toFixed(2) : '0.00') + '%'
        + ' · CVR ' + (clicks ? (convs / clicks * 100).toFixed(2) : '0.00') + '%（平台记账口径）',
        'fact:perf:' + day, { impressions: imps, clicks: clicks, conversions: convs, source_table: 'creatives' });
      if (r.ok && !r.dup) out.perf_fact++;
    }

    // ③ 转化事实：真实发生过的转化事件分布（创意要呼应"用户实际完成了什么"）
    const convs2 = await safeQuery(
      `SELECT type, COUNT(*) n FROM conv_log
        WHERE campaign_id IN (SELECT id FROM adv_campaign WHERE advertiser=?)
        GROUP BY type ORDER BY n DESC LIMIT 8`, [adv]);
    cand.conv_fact = convs2.length;
    for (const c of convs2) {
      const t = String(c.type || '').trim();
      if (!t) continue;
      const r = await groundInsert(adv, 'conv_fact', '转化事件：' + t,
        '已发生转化事件 ' + t + ' 共 ' + (Number(c.n) || 0) + ' 次（平台记账口径，去重后）',
        'fact:conv:' + t, { event: t, n: Number(c.n) || 0, source_table: 'conv_log' });
      if (r.ok && !r.dup) out.conv_fact++;
    }

    // ④ 落地页：创意要指向真实落地页，不能编 URL
    const lands = await safeQuery(
      `SELECT DISTINCT landing_url FROM creatives WHERE advertiser=? AND landing_url<>'' LIMIT 5`, [adv]);
    cand.landing_fact = lands.length;
    for (const l of lands) {
      const u = String(l.landing_url || '').trim();
      if (!u) continue;
      const r = await groundInsert(adv, 'landing_fact', '落地页：' + u.slice(0, 60), '本账号在投落地页：' + u,
        'fact:landing:' + crypto.createHash('sha1').update(u).digest('hex').slice(0, 16),
        { landing_url: u, source_table: 'creatives' });
      if (r.ok && !r.dup) out.landing_fact++;
    }

    const created = out.winning_ad + out.perf_fact + out.conv_fact + out.landing_fact;
    const skippedTotal = (cand.winning_ad + cand.perf_fact + cand.conv_fact + cand.landing_fact) - created;
    res.json({
      ok: true, created: created, skipped: skippedTotal, by_kind: out, candidates: cand,
      min_impressions: minImps,
      sources: [
        { kind: 'winning_ad', label: '赢家素材', from: 'creatives（CTR 排名，曝光≥' + minImps + '）' },
        { kind: 'perf_fact', label: '投放表现事实', from: 'creatives 聚合（曝光/点击/转化）' },
        { kind: 'conv_fact', label: '转化事实', from: 'conv_log（本账号计划的转化事件分布）' },
        { kind: 'landing_fact', label: '落地页', from: 'creatives.landing_url' },
      ],
      note: created
        ? ('已采集 ' + created + ' 条平台自有事实（赢家素材 ' + out.winning_ad + ' / 表现 ' + out.perf_fact + ' / 转化 ' + out.conv_fact + ' / 落地页 ' + out.landing_fact + '），生成时会按角度挂出处')
        : (skippedTotal ? '这些事实都已入库，无需重复采集' : '本账号还没有可采集的投放数据：先建计划跑出曝光，或用下方「批量导入」导入你自己的评论/问卷'),
    });
  });

  // ── 批量导入（评论/评价/问卷/工单的主路径）────────────────────────────
  // 为什么必须有它：让客户一条条把评论贴进输入框是不可能的流程（走查原话：
  // "不可能将评论贴进来"）。真实用法是从【客户自己的系统】导出后一次导入 —— 客服工单、
  // 应用内反馈、问卷、已授权的评论导出，CSV 或每行一条。这也是 MCP / 脚本的落点：
  // 外部 Agent 直接 POST 这个端点即可，不需要新协议。
  // 合规：只接第一方数据（自有系统导出）与已授权数据；平台不代爬第三方评论（见 /sources）。
  app.post('/api/advertiser/ground-inputs/import', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureGroundTable();
    const adv = advOf(req);
    const ip = groundIp(req);
    const b = req.body || {};
    const kind = GROUND_MANUAL_KINDS.indexOf(b.kind) >= 0 ? b.kind : 'comment';
    const sourceName = String(b.source || b.source_name || '').trim().slice(0, 120) || '批量导入';
    // 支持两种输入：items 数组（{title, content}）或 text 文本块（每行一条，CSV 可用逗号分首列标题）
    let items = [];
    if (Array.isArray(b.items)) {
      items = b.items.map(function (x) {
        return { title: String((x && x.title) || '').trim(), content: String((x && x.content) || (typeof x === 'string' ? x : '')).trim() };
      });
    } else {
      items = String(b.text || '').split(/\r?\n/).map(function (line) {
        const s = line.trim();
        if (!s) return null;
        const m = s.match(/^([^,\t]{0,60})[,\t]\s*(.+)$/);   // "标题,内容" 也算
        return m ? { title: m[1].trim(), content: m[2].trim() } : { title: '', content: s };
      }).filter(Boolean);
    }
    items = items.filter(function (x) { return x.content; }).slice(0, 200);
    if (!items.length) return res.status(400).json({ error: '没有可导入的内容（每行一条，或 CSV「标题,内容」；单次最多 200 条）' });
    if (!groundRateOk('imp:' + adv, 6, 10 * 60 * 1000)) {
      return res.status(429).json({ error: '批量导入过于频繁（6 次/10 分钟）' });
    }
    let created = 0, skipped = 0;
    const failed = [];
    for (const it of items) {
      const dedup = 'imp:' + crypto.createHash('sha1').update(kind + '|' + it.content).digest('hex').slice(0, 16);
      const r = await groundInsert(adv, kind, it.title || (sourceName + ' #' + (created + 1)), it.content, dedup,
        { source_name: sourceName, imported: 1, ip: ip });
      if (r.ok && !r.dup) created++;
      else if (r.ok) skipped++;
      else failed.push(r.error);
    }
    await security.logAudit(req, 'ground_input:import', adv, 'source=' + sourceName + ' created=' + created + ' skipped=' + skipped).catch(function () {});
    res.json({ ok: true, kind: kind, source: sourceName, total: items.length, created: created, skipped: skipped,
      note: created ? ('已导入 ' + created + ' 条' + (skipped ? '（重复跳过 ' + skipped + ' 条）' : '') + '，来源标注为「' + sourceName + '」')
        : '全部已存在（按内容去重），没有新增' });
  });

  // ── 语料来源说明（合规边界写在这儿，前端直接渲染，不靠口头解释）────────
  app.get('/api/advertiser/ground-inputs/sources', security.requireAuth('admin', 'advertiser'), function (req, res) {
    res.json({
      ok: true,
      auto: [
        { kind: 'winning_ad', label: '赢家素材', how: '自动（本账号 CTR 排名素材）' },
        { kind: 'perf_fact', label: '投放表现事实', how: '自动（素材库聚合）' },
        { kind: 'conv_fact', label: '转化事实', how: '自动（conv_log 事件分布）' },
        { kind: 'landing_fact', label: '落地页', how: '自动（在投落地页）' },
      ],
      manual: ['winning_ad', 'review', 'comment'],
      import_endpoint: 'POST /api/advertiser/ground-inputs/import（items 数组或 text 每行一条；MCP/脚本可直接调）',
      // 合规边界：为什么这里没有"帮我抓取某某平台的评论"
      why_no_scraping: [
        '第三方平台 ToS 明确禁止抓取用户评论 —— 合同责任，且实践中极易被风控封禁。',
        '爬来的评论无法证明授权链路，进创意生成会把合规风险转成广告主的对外陈述风险。',
        '平台 VOC 净室同样拒绝 crawled_reviews 渠道（见 voc_cleanroom.js）：只接第一方与已授权数据。',
      ],
      how_to_get_voice: [
        '从你自己的系统导出：客服工单、应用内反馈、问卷、售后记录 → 批量导入（CSV / 每行一条）。',
        '评论平台官方后台的导出功能 / 开放 API（你自己的账号）→ 批量导入。',
        '想自动化：让 Agent 或脚本直接 POST 导入端点，不用新协议。',
      ],
    });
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

  // ── 挂载到已有计划（P2-7，2026-10-31）：A/B 素材组不是只能开新计划 ──
  // 此前批量流水线只有「建 3 条新计划并绑定」一条路；要给跑量中的计划追加素材组
  // 只能去素材库手动逐支绑定。现在把已入库的创意一键挂到现有计划，
  // SSP 主链路 creativeAb.pick（Thompson × 公平分配 × 疲劳降权）自动在多素材间分曝光。
  app.post('/api/advertiser/creative-task/:id/attach', security.requireAuth('admin', 'advertiser'), async function (req, res) {
    await ensureTable();
    const adv = advOf(req);
    const cid = Number((req.body || {}).campaign_id) || 0;
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try {
      const [[t]] = await pool.query('SELECT * FROM creative_task WHERE id=? AND advertiser=?', [req.params.id, adv]);
      if (!t) return res.status(404).json({ error: '任务不存在' });
      const [[c]] = await pool.query('SELECT id,advertiser FROM adv_campaign WHERE id=?', [cid]);
      if (!c) return res.status(404).json({ error: '计划不存在' });
      if (req.account && req.account.t === 'advertiser' && String(c.advertiser) !== String(adv)) {
        return res.status(403).json({ error: '越权：该计划不属于当前广告主' });
      }
      const ids = parseJson(t.creative_ids, []);
      if (!ids.length) return res.status(400).json({ error: '请先执行「入库选中素材」（第 ④ 步按钮 ①），再挂载到计划' });
      const [own] = await pool.query('SELECT id FROM creatives WHERE id IN (?) AND advertiser=?', [ids, adv]);
      const okIds = (own || []).map(x => x.id);
      if (!okIds.length) return res.status(400).json({ error: '任务关联素材不存在或不属于当前广告主' });
      let bound = 0;
      for (const id of okIds) {
        try {
          const [r] = await pool.query('INSERT IGNORE INTO campaign_creative (campaign_id, creative_id, advertiser) VALUES (?,?,?)', [cid, id, adv]);
          bound += r.affectedRows || 0;
        } catch (e) {}
      }
      await security.logAudit(req, 'creative_task:attach', 'task#' + t.id, 'campaign=' + cid + ' bound=' + bound).catch(function () {});
      res.json({ ok: true, campaign_id: cid, bound, creative_ids: okIds,
        note: '已挂载到计划 #' + cid + '；SSP 主链路按 Thompson 后验自动分配曝光，无需人工调权重' });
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
