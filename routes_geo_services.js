/**
 * routes_geo_services.js —— 增长服务交付台（GEO 服务的平台侧交付底座）
 * ---------------------------------------------------------------
 * 挂载（server.js，一行）：
 *   require('./routes_geo_services')({ app, pool, security, notify: pushAlertWebhook });
 *
 * 定位：服务费走线下合同（平台不碰钱），平台的角色是【交付工具箱 + 交付证据链】：
 *   GET  /api/admin/geo/services        服务档案总览（交付人"今日该做什么"的数据源）
 *   POST /api/admin/geo/bind            交付人代客户绑定监控域名（管理员动作，不受自助档位限）
 *   POST /api/admin/geo/unbind          代客户解绑
 *   GET  /api/admin/geo/report          客户月报数据（健康时序/diff/整改清单/工单）
 *   POST /api/admin/geo/workorders      生成整改工单（体检 suggestions → 可跟踪清单）
 *   PUT  /api/admin/geo/workorders/:id  工单状态（done 记录当时分数 → 验收看分数回升）
 *   POST /api/admin/geo/report/email    把月报发给客户（SMTP 配置才发）
 *
 * 纪律：只读+工单类写操作，不碰资金；一切"验收"以 landing_check 真实体检分为准，不编造。
 */
'use strict';
const landingHealth = require('./landing_health');
const visibility = require('./visibility');
const { isMockEmail } = require('./mail_guard');

async function ensureTables(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS geo_workorders (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    advertiser VARCHAR(128) DEFAULT '',
    domain VARCHAR(255) NOT NULL,
    item TEXT NOT NULL,
    owner VARCHAR(32) DEFAULT 'client',
    status VARCHAR(16) DEFAULT 'open',
    score_at_open INT DEFAULT 0,
    score_at_close INT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX idx_domain (domain, status)
  )`).catch(e => { if (!/already exists/i.test(e.message)) throw e; });
}

module.exports = function register(ctx) {
  const { app, pool, security, notify } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_geo_services] missing ctx: app/pool/security');
  const mon = require('./routes_monitor');
  const seoCheckMod = require('./routes_seo_check');
  const ADMIN = security.requireAuth('admin');

  // ── 服务档案总览：每个绑定域名一行（档位/到期/最新分/状态标签）────────
  app.get('/api/admin/geo/services', ADMIN, async (req, res) => {
    try {
      await mon.ensureTables(pool);
      await landingHealth.ensureTable(pool);
      const [doms] = await pool.query(
        "SELECT advertiser, domain, role, report_email, created_at FROM monitor_domains WHERE status='active' ORDER BY advertiser, role").catch(() => [[]]);
      const [subs] = await pool.query(
        "SELECT advertiser, plan, expires_at FROM monitor_subscriptions WHERE status='active' AND expires_at > NOW()").catch(() => [[]]);
      const subBy = {}; for (const s of (subs || [])) subBy[s.advertiser] = s;
      const [leads] = await pool.query(
        "SELECT COUNT(*) n FROM growth_leads WHERE status='new' AND created_at < NOW() - INTERVAL 2 DAY").catch(() => [[]]);
      const out = [];
      for (const d of (doms || [])) {
        const url = 'https://' + d.domain;
        const latest = await landingHealth.latestOf(pool, url).catch(() => null);
        const plan = subBy[d.advertiser] ? 'pro' : 'free';
        const intervalDays = plan === 'pro' ? 7 : 30;
        const checkedAt = latest ? new Date(latest.checked_at) : null;
        const stale = !checkedAt || (Date.now() - checkedAt.getTime()) > intervalDays * 86400 * 1000;
        out.push({
          advertiser: d.advertiser, domain: d.domain, role: d.role, report_email: d.report_email,
          plan, expires_at: subBy[d.advertiser] ? subBy[d.advertiser].expires_at : null,
          score: latest ? Number(latest.score) : null, checked_at: latest ? latest.checked_at : null,
          stale, next_due: checkedAt ? new Date(checkedAt.getTime() + intervalDays * 86400 * 1000) : null,
        });
      }
      // 待办：过期巡检域名 / Pro 临期（7d）/ 超 48h 未跟线索
      const [expiring] = await pool.query(
        "SELECT advertiser, expires_at FROM monitor_subscriptions WHERE status='active' AND expires_at > NOW() AND expires_at <= NOW() + INTERVAL 7 DAY").catch(() => [[]]);
      res.json({
        ok: true, services: out,
        todo: {
          stale_domains: out.filter(s => s.stale).map(s => ({ advertiser: s.advertiser, domain: s.domain })),
          expiring_pro: (expiring || []).map(r => ({ advertiser: r.advertiser, expires_at: r.expires_at })),
          leads_backlog: Number(leads[0] && leads[0].n) || 0,
        },
        note: '服务费走线下合同，本页只做交付与证据：档案 / 月报 / 工单 / 到期提醒。',
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 交付人代客户绑定 / 解绑（管理员动作，不受自助档位限制）────────────
  app.post('/api/admin/geo/bind', ADMIN, async (req, res) => {
    try {
      await mon.ensureTables(pool);
      const b = req.body || {};
      const adv = String(b.advertiser || '').trim().slice(0, 128);
      const domain = String(b.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
      if (!adv || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return res.status(400).json({ ok: false, error: 'advertiser 与合法 domain 必填' });
      const role = b.role === 'competitor' ? 'competitor' : 'own';
      await pool.query(
        `INSERT INTO monitor_domains (advertiser,domain,role,report_email) VALUES (?,?,?,?)
         ON DUPLICATE KEY UPDATE status='active', role=VALUES(role), report_email=VALUES(report_email)`,
        [adv, domain, role, String(b.report_email || '').trim()]);
      // 绑定即首检（fire-and-forget）：客户意愿最高的时刻立刻拿到基线分
      (async () => {
        try {
          const data = await seoCheckMod.runSeoCheck('https://' + domain);
          await landingHealth.recordCheck(pool, { url: 'https://' + domain, score: data.finalScore, findings: data, source: 'monitor', advertiser: adv });
          if (typeof notify === 'function') notify({ level: 'info', kind: 'geo_bind', msg: '增长服务绑定 ' + domain + '（' + adv + '）首检 ' + data.finalScore + ' 分' });
        } catch (e) { /* 首检失败留给巡检补 */ }
      })();
      res.json({ ok: true, domain, advertiser: adv, note: '已绑定，正在立即首检（约 10 秒后可在服务档案看到基线分）。' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/admin/geo/unbind', ADMIN, async (req, res) => {
    try {
      const b = req.body || {};
      const domain = String(b.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
      if (!domain) return res.status(400).json({ ok: false, error: 'domain 必填' });
      await pool.query("UPDATE monitor_domains SET status='inactive' WHERE domain=?", [domain]);
      res.json({ ok: true, domain });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 客户月报数据：健康时序 + diff + 整改清单（工单状态一并返回）──────
  app.get('/api/admin/geo/report', ADMIN, async (req, res) => {
    try {
      await landingHealth.ensureTable(pool);
      await ensureTables(pool);
      const domain = String((req.query || {}).domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
      if (!domain) return res.status(400).json({ ok: false, error: 'domain 必填' });
      const url = 'https://' + domain;
      const [checks] = await pool.query(
        'SELECT score, source, checked_at, findings FROM landing_check WHERE url_hash=? ORDER BY id DESC LIMIT 12',
        [landingHealth.hashOf(url)]).catch(() => [[]]);
      const list = (checks || []).reverse(); // 旧→新
      const latest = list[list.length - 1] || null;
      const prev = list[list.length - 2] || null;
      const parse = (r) => { try { return JSON.parse((r && r.findings) || '{}'); } catch (e) { return {}; } };
      const latestF = latest ? parse(latest) : {};
      const [wo] = await pool.query('SELECT * FROM geo_workorders WHERE domain=? ORDER BY id DESC LIMIT 50', [domain]).catch(() => [[]]);
      const [[mon0]] = await pool.query('SELECT advertiser, role FROM monitor_domains WHERE domain=? AND status=\'active\' LIMIT 1', [domain]).catch(() => [[null]]);
      // 可见性提及（目标域若匹配）——数据攒够后这部分自动成为报告的第二节
      const [[visN]] = await pool.query('SELECT COUNT(*) n FROM ai_visibility_log WHERE target_domain=?', [landingHealth.normalizeUrl(url)]).catch(() => [[{ n: 0 }]]);
      const [[visM]] = await pool.query('SELECT COUNT(*) n FROM ai_visibility_log WHERE target_domain=? AND mentioned=1', [landingHealth.normalizeUrl(url)]).catch(() => [[{ n: 0 }]]);
      res.json({
        ok: true, domain,
        advertiser: mon0 ? mon0.advertiser : '',
        role: mon0 ? mon0.role : null,
        generated_at: new Date(),
        checks: list.map(r => ({ score: Number(r.score), checked_at: r.checked_at, source: r.source })),
        latest: latest ? { score: Number(latest.score), checked_at: latest.checked_at } : null,
        prev: prev ? { score: Number(prev.score), checked_at: prev.checked_at } : null,
        diff: (latest && prev) ? Number(latest.score) - Number(prev.score) : null,
        suggestions: latestF.suggestions || [],
        workorders: wo || [],
        visibility: { runs: Number(visN.n) || 0, mentions: Number(visM.n) || 0, note: 'LLM 提及度（模拟答案引擎口径），非真实引擎引用率' },
        disclaimer: '健康分来自 AppLink 真实抓取体检；与投放成本通过质量度因子（0.9–1.05）联动。',
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 整改工单：体检 suggestions → 可跟踪清单；done 记录当时分数做验收 ──
  app.post('/api/admin/geo/workorders', ADMIN, async (req, res) => {
    try {
      await ensureTables(pool);
      const b = req.body || {};
      const domain = String(b.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
      const items = (Array.isArray(b.items) ? b.items : []).map(s => String(s || '').trim()).filter(Boolean).slice(0, 20);
      if (!domain || !items.length) return res.status(400).json({ ok: false, error: 'domain 与 items 必填' });
      const latest = await landingHealth.latestOf(pool, 'https://' + domain).catch(() => null);
      const scoreAtOpen = latest ? Number(latest.score) : 0;
      const values = items.map(it => [String(b.advertiser || ''), domain, it.slice(0, 300), b.owner === 'team' ? 'team' : 'client', 'open', scoreAtOpen]);
      await pool.query('INSERT INTO geo_workorders (advertiser,domain,item,owner,status,score_at_open) VALUES ?', [values]);
      res.json({ ok: true, created: values.length, score_at_open: scoreAtOpen,
        note: '工单已建。验收口径：该域名后续体检分高于开单分即视为整改见效；全部 done 且分数回升可标 verified。' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.put('/api/admin/geo/workorders/:id', ADMIN, async (req, res) => {
    try {
      await ensureTables(pool);
      const st = String((req.body || {}).status || '');
      if (['open', 'done', 'verified', 'dropped'].indexOf(st) < 0) return res.status(400).json({ ok: false, error: 'status 需为 open/done/verified/dropped' });
      if (st === 'done') {
        const [[w]] = await pool.query('SELECT domain FROM geo_workorders WHERE id=?', [req.params.id]).catch(() => [[null]]);
        if (!w) return res.status(404).json({ ok: false, error: '工单不存在' });
        const latest = await landingHealth.latestOf(pool, 'https://' + w.domain).catch(() => null);
        await pool.query('UPDATE geo_workorders SET status=?, score_at_close=? WHERE id=?',
          [st, latest ? Number(latest.score) : null, Number(req.params.id) || 0]);
      } else {
        await pool.query('UPDATE geo_workorders SET status=? WHERE id=?', [st, Number(req.params.id) || 0]);
      }
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  // ── 月报邮件：把报告摘要发给客户（SMTP 配置才发）──────────────────────
  app.post('/api/admin/geo/report/email', ADMIN, async (req, res) => {
    try {
      const b = req.body || {};
      const domain = String(b.domain || '').trim();
      const to = String(b.to || '').trim();
      if (!domain || !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(to)) return res.status(400).json({ ok: false, error: 'domain 与有效收件邮箱必填' });
      if (isMockEmail(to)) return res.status(400).json({ ok: false, error: '测试邮箱域名不可投递（会导致硬退信），请使用真实邮箱或用打印/PDF 交付' });
      if (!process.env.SMTP_HOST || !process.env.SMTP_USER) return res.status(400).json({ ok: false, error: 'SMTP 未配置，邮件不可发；请用打印/PDF 交付' });
      const nodemailer = require('nodemailer');
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587,
        secure: Number(process.env.SMTP_PORT) === 465,
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      });
      // 报告数据现算，邮件只发摘要；完整版让客户在报告页/打印 PDF 里看
      const [checks] = await pool.query(
        'SELECT score, checked_at FROM landing_check WHERE url_hash=? ORDER BY id DESC LIMIT 12',
        [landingHealth.hashOf(/^https?:\/\//.test(domain) ? domain : ('https://' + domain))]).catch(() => [[]]);
      const list = (checks || []).reverse();
      const latest = list[list.length - 1], first = list[0];
      const lines = [
        '【AppLink】落地页健康月报 · ' + domain,
        '',
        '最新健康分：' + (latest ? latest.score : '—') + '/100' +
          (first && list.length > 1 ? ('（周期起点 ' + first.score + '，净变化 ' + (latest.score - first.score >= 0 ? '+' : '') + (latest.score - first.score) + '）') : ''),
        '检查次数：' + list.length + '（自动巡检）',
        '',
        '本期待整改（按优先级）：',
        '· 见报告页整改清单；每项完成重跑体检即自动验收。',
        '',
        '说明：健康分来自真实抓取体检，并已通过质量度因子参与竞价排序——整改直接降低获客成本。',
        '查看完整趋势与整改清单：https://dellai.xyz/geo-report.html?domain=' + encodeURIComponent(domain),
      ];
      await transporter.sendMail({
        from: process.env.SMTP_FROM || 'no-reply@applink.demo', to,
        subject: '【AppLink】落地页健康月报 · ' + domain + (latest ? (' · ' + latest.score + ' 分') : ''),
        text: lines.join('\n'),
      });
      res.json({ ok: true, sent_to: to });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
