/**
 * routes_growth_lead.js —— 需求⑤「AI 增长工作台」路由
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_growth_lead')({ app, pool, security, rateOk: pubProbeOk, clientIp, notify: pushAlertWebhook });
 *
 * 权限口径：
 *   - POST /api/public/growth/lead   匿名 + 按 IP 限流（免费工具查完即留资，先登录等于把
 *     刚看到价值的用户挡在门外；鉴权用"意图"换"费率"：限流兜住滥用，不留资看不到跟进链接）。
 *   - GET  /api/leads/growth*        仅 admin（线索是运营资产，不对租户开放）。
 *
 * 与 /api/public/app-report 的关系：留存资的粘性来自"查询 → 看到提升区间 → 留资 → 有人跟进"，
 * 所以线索必须带上下文（bundle/网络数/评分/预估区间），运营跟进时才有一致口径。
 * 触达自动化：线索落库后经 notify（pushAlertWebhook）推飞书——"谁定期看端点"被 push 消灭掉；
 *   推送失败/未配置静默跳过，绝不阻塞留资主流程。
 */
module.exports = function register(ctx) {
  const { app, pool, security, rateOk, clientIp, notify } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_growth_lead] missing ctx: app/pool/security');
  const growthLead = require('./growth_lead');

  const ipOf = (req) => (typeof clientIp === 'function' ? clientIp(req) : String((req.headers['x-forwarded-for'] || req.ip || '')).split(',')[0].trim());

  // ── 匿名留资（免费工具页调用）────────────────────────────────────
  app.post('/api/public/growth/lead', async (req, res) => {
    const ip = ipOf(req);
    if (typeof rateOk === 'function' && !rateOk('growth-lead:' + ip)) {
      return res.status(429).json({ ok: false, error: '操作过于频繁，请 1 分钟后再试' });
    }
    const b = req.body || {};
    const src = String(b.source || 'app-report').slice(0, 32);
    let up = { pct_low: 0, pct_high: 0, basis: [], disclaimer: '' };
    let note = b.note, domain = b.domain, next;
    if (src === 'ecpm-score') {
      // 跟进口径服务端重建：该形态的真实胜出价分位来自 bid_win_log 重算，用户自报出价只做参考
      const bench = await growthLead.formatBenchmark(pool, b.format);
      note = [
        'eCPM′ 打分器留资',
        '形态=' + String(b.format || '').slice(0, 16),
        '出价=' + String(b.bidType || '') + ' ' + String(b.bid || ''),
        '折算eCPM=' + String(b.unifiedEcpm || ''),
        (bench && bench.n) ? ('基准P50=' + bench.p50 + ' P75=' + bench.p75 + ' (n=' + bench.n + ')') : '该形态暂无足够竞胜样本',
      ].join('; ').slice(0, 512);
      next = [
        { label: '注册广告主，让真实竞价替你出这个价', url: '/register.html#advertiser' },
        { label: '建计划并提审', url: '/campaigns.html' },
        { label: 'OpenRTB 接入文档', url: '/docs.html' },
      ];
    } else if (src === 'seo-check') {
      note = ('落地页体检留资: url=' + String(b.url || '').slice(0, 160) + ' score=' + String(b.finalScore == null ? '?' : b.finalScore) + '/100').slice(0, 512);
      domain = String(b.url || '').slice(0, 128);
      next = [
        { label: '注册广告主，投放体检过的落地页', url: '/register.html#advertiser' },
        { label: '再看一遍落地页可读性差异', url: '/tool/seo-check.html' },
      ];
    } else {
      // 提升区间服务端重算：客户端传的值只是展示，绝不信客户端自报（否则区间可被任意伪造）
      up = growthLead.estimateUplift({
        network_count: b.network_count, rating: b.rating, category: b.category,
      });
    }
    const r = await growthLead.recordGrowthLead(pool, {
      contact: b.contact, bundle: b.bundle, app_name: b.app_name || b.name, domain,
      source: src,
      uplift_low: up.pct_low, uplift_high: up.pct_high,
      network_count: Number(b.network_count) || 0, rating: Number(b.rating) || 0,
      category: String(b.category || '').slice(0, 64), note,
      ip, ua: String(req.headers['user-agent'] || '').slice(0, 255),
    });
    if (!r.ok) return res.status(400).json(r);
    // 新线索/更新即时推飞书（谁负责跟进的人在群里，而不是在端点前）
    if (typeof notify === 'function') {
      try {
        notify({ level: 'info', kind: 'growth_lead',
          msg: (r.updated ? '线索更新' : '新线索') + ' #' + r.id + ' [' + src + '] ' + b.contact +
            '｜' + String(note || '').slice(0, 140),
          metric: { id: r.id, source: src, contact: b.contact, bundle: b.bundle || '', domain: domain || '' } });
      } catch (e) { /* 推送失败不阻塞留资 */ }
    }
    if (!next) {
      next = [
        { label: '注册并申报产品线', url: '/register.html#publisher' },
        { label: '查看 SDK 接入自检工具', url: '/sdk-guide.html' },
        { label: '了解 AppLink 归因回传', url: '/adv-attribution.html' },
      ];
    }
    res.json({
      ok: true, id: r.id, updated: !!r.updated, uplift: up, next,
      note: r.updated ? '7 天内同一联系方式已记录过，本次已更新预估区间。' : '已记录，运营会按你留下的联系方式跟进。',
    });
  });

  // ── 管理员：线索列表 + 漏斗统计 ──────────────────────────────────
  app.get('/api/leads/growth', security.requireAuth('admin'), async (req, res) => {
    try {
      const [leads, stats] = await Promise.all([
        growthLead.leadsList(pool, { days: req.query.days, limit: req.query.limit, q: req.query.q, status: req.query.status }),
        growthLead.leadStats(pool),
      ]);
      res.json({ ok: true, stats, count: leads.length, leads });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // CSV 导出（运营拉给销售跟进用）
  app.get('/api/leads/growth.csv', security.requireAuth('admin'), async (req, res) => {
    try {
      const leads = await growthLead.leadsList(pool, { days: req.query.days || 90, limit: 5000, q: req.query.q, status: req.query.status });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="growth_leads.csv"');
      res.send(growthLead.toCsv(leads));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 更新跟进状态
  app.put('/api/leads/growth/:id', security.requireAuth('admin'), async (req, res) => {
    try {
      const b = req.body || {};
      const r = await growthLead.updateLeadStatus(pool, req.params.id, b.status, b.note);
      if (!r.ok) return res.status(400).json(r);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
