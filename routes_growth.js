/**
 * 增长套件路由（BP §4.10 / §6.9 的 P1 交付）
 * ---------------------------------------------------------------
 * 收敛在这里的原因与 routes_creative_auto.js 相同：不再往 755KB 的 server.js
 * 里插路由（之前插出过"路由处理器未闭合 → 顶层代码被吞"的事故）。
 *
 * 挂载方式（server.js）：
 *   require('./routes_growth')({ app, pool, security, resolveAdvScope, insights, autoBid, growthTemplate });
 *
 * 覆盖：
 *   ① AI 增长看板洞察层   GET  /api/advertiser/insights
 *   ② 垂直增长模板        GET  /api/growth-templates | /:key | POST /apply
 *   ③ 多 Network eCPM 对比 GET /api/network/ecpm-compare
 *   ④ Auto-bid 出价侧     GET/PUT /api/auto-bid/config | POST /learn | GET /preview
 */
module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope, insights, autoBid, growthTemplate, breakerState } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_growth] missing ctx: app/pool/security');

  const ADV = security.requireAuth('admin', 'advertiser');

  // ── ① AI 增长看板 · 洞察层 ────────────────────────────────
  app.get('/api/advertiser/insights', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      const r = await insights.build({
        advertiser: adv, days: req.query.days, campaign_id: req.query.campaign_id,
      });
      res.json(r);
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ② 垂直增长模板 ───────────────────────────────────────
  app.get('/api/growth-templates', security.requireAuth('admin', 'advertiser', 'publisher'), (req, res) => {
    res.json({ ok: true, templates: growthTemplate.list() });
  });
  app.get('/api/growth-templates/:key', security.requireAuth('admin', 'advertiser', 'publisher'), (req, res) => {
    const t = growthTemplate.get(req.params.key);
    if (!t) return res.status(404).json({ error: 'unknown template' });
    res.json({ ok: true, template: t });
  });
  // 一键应用：为该媒体按模板创建广告位组合（幂等）
  app.post('/api/growth-templates/apply', security.requireAuth('admin', 'publisher'), async (req, res) => {
    const b = req.body || {};
    // 媒体只能给自己应用；管理员可指定 publisher
    const publisher = (req.account && req.account.t === 'publisher')
      ? (req.account.s || req.account.scope) : String(b.publisher || '').trim();
    if (!publisher) return res.status(400).json({ error: 'publisher required' });
    try {
      const r = await growthTemplate.apply({ publisher, template_key: b.template_key || b.template });
      res.json(r);
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ③ 多 Network eCPM 对比（Waterfall vs Bidding 的眼睛）────
  // 数据源 bid_bid_log（每个需求方的真实报价与是否胜出），不是估算。
  app.get('/api/network/ecpm-compare', security.requireAuth('admin', 'publisher', 'advertiser'), async (req, res) => {
    const days = Math.max(1, Math.min(90, Number(req.query.days || 7)));
    try {
      let rows = [];
      try {
        const [r] = await pool.query(
          `SELECT partner, COUNT(*) AS bids, COALESCE(SUM(won),0) AS wins,
                  ROUND(AVG(price_micros)/1e6,4) AS avg_cpm_cny,
                  ROUND(MAX(price_micros)/1e6,4) AS max_cpm_cny,
                  ROUND(COALESCE(SUM(CASE WHEN won THEN price_micros ELSE 0 END),0)/1e6,4) AS spend_cny
             FROM bid_bid_log
            WHERE created_at >= NOW() - INTERVAL ? DAY
            GROUP BY partner ORDER BY avg_cpm_cny DESC`, [days]);
        rows = r || [];
      } catch (e) {
        // 老库可能没有 created_at → 退化为全量聚合（仍可用，只是不带时间过滤）
        const [r] = await pool.query(
          `SELECT partner, COUNT(*) AS bids, COALESCE(SUM(won),0) AS wins,
                  ROUND(AVG(price_micros)/1e6,4) AS avg_cpm_cny,
                  ROUND(MAX(price_micros)/1e6,4) AS max_cpm_cny,
                  ROUND(COALESCE(SUM(CASE WHEN won THEN price_micros ELSE 0 END),0)/1e6,4) AS spend_cny
             FROM bid_bid_log GROUP BY partner ORDER BY avg_cpm_cny DESC`);
        rows = r || [];
      }
      // 填充率 / 延迟：来自 net_bid_request 埋点（发过几次询价、平均响应耗时）。
      // 埋点表未建/为空 → 置 null（不编造）：没有询价埋点就诚实说"暂无"，与 0% 区分开。
      const reqBy = {};
      try {
        const [nr] = await pool.query(
          `SELECT partner, COUNT(*) AS requests, COALESCE(SUM(got_bid),0) AS fills, ROUND(AVG(latency_ms),0) AS avg_latency_ms
             FROM net_bid_request
            WHERE created_at >= NOW() - INTERVAL ? DAY
            GROUP BY partner`, [days]);
        (nr || []).forEach(x => { reqBy[String(x.partner)] = { requests: Number(x.requests) || 0, fills: Number(x.fills) || 0, avg_latency_ms: x.avg_latency_ms == null ? null : Number(x.avg_latency_ms) }; });
      } catch (e) { /* 埋点表未建 → requests 全为 null */ }
      const total = rows.reduce((s, x) => s + Number(x.bids || 0), 0);
      // 熔断可视（P1，2026-10-19）：该 partner 的进程内熔断器当前是否跳闸（跳闸 = 60s 内不再向它询价）
      const bs = (typeof breakerState === 'function') ? (breakerState() || {}) : null;
      const breakerOf = (name) => {
        if (!bs) return null;
        const hit = (m) => (m && typeof m.get === 'function') ? (m.get(String(name)) || null) : null;
        const st = hit(bs.partner) || hit(bs.local);
        if (!st) return { open: false, until_ms: 0, fails: 0 };
        return { open: !!(st.until && st.until > Date.now()), until_ms: Number(st.until) || 0, fails: Number(st.fails) || 0 };
      };
      const data = rows.map(x => {
        const rq = reqBy[String(x.partner)] || null;
        const requests = rq ? rq.requests : null;
        const brk = breakerOf(x.partner);
        return Object.assign({}, x, {
          breaker: brk ? brk.open : null,
          breaker_until_ms: brk ? brk.until_ms : null,
          win_rate: Number(x.bids) ? +((Number(x.wins) / Number(x.bids)) * 100).toFixed(2) : 0,
          bid_share: total ? +((Number(x.bids) / total) * 100).toFixed(2) : 0,
          requests,
          // 填充率/延迟只用埋点表自身口径（fills/requests），恒 ≤100%；埋点未覆盖的周期显示 null，不拿 bid 历史凑数
          fill_rate: (rq && requests > 0) ? +((rq.fills / requests) * 100).toFixed(2) : null,
          avg_latency_ms: rq ? rq.avg_latency_ms : null,
        });
      });
      res.json({
        ok: true, days, rows: data,
        note: data.length ? '' : '暂无多 Network 报价数据（bid_bid_log 为空）：接入外部 Network 或开启并行竞价后这里才有数',
        readme: 'avg_cpm_cny=平均报价(元/千次)；win_rate=胜出率；bid_share=参拍占比；fill_rate=填充率(埋点 got_bid/询价)；avg_latency_ms=平均响应耗时(ms)；breaker=该需求方进程内熔断器是否跳闸（true=60s 内不再询价，持续跳闸说明对方不稳定或超时）。询价次数/填充率/延迟仅覆盖"询价埋点上线至今"的周期（net_bid_request），与 bid_bid_log 的历史报价不完全同窗；用于判断"谁在给高价 / 谁常填充 / 谁响应慢 / 谁被熔断"',
      });
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  // ── ④ Auto-bid 出价侧 ────────────────────────────────────
  app.get('/api/auto-bid/config', ADV, async (req, res) => {
    const cid = Number(req.query.campaign_id || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try { res.json(await autoBid.getConfig(cid)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/auto-bid/config', ADV, async (req, res) => {
    const cid = Number((req.body && req.body.campaign_id) || req.query.campaign_id || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try { res.json(await autoBid.setConfig(cid, req.body || {})); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/auto-bid/learn', ADV, async (req, res) => {
    const cid = Number((req.body && req.body.campaign_id) || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try { res.json(await autoBid.learn(cid, req.body || {})); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/auto-bid/preview', ADV, async (req, res) => {
    const cid = Number(req.query.campaign_id || 0);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    try {
      res.json(await autoBid.preview(cid, {
        hour: req.query.hour != null ? Number(req.query.hour) : null,
        format: req.query.format || '',
        country: req.query.country || '',
        value_tier: req.query.value_tier || '',
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 价值档调试端点（P2 占位）：给定 country/format 看规则版近似档位与来源，明确 not-for-billing。
  app.get('/api/auto-bid/value-tier', ADV, (req, res) => {
    try {
      const t = autoBid.valueTierFor({
        country: req.query.country || '', format: req.query.format || '', advertiser: req.query.advertiser || '',
      });
      res.json(Object.assign({ ok: true, note: '规则版近似，非 LTV 塔；仅作可学习分段维度，不参与计费/赔付/结算' }, t));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ── AI 任务完成深度 → 广告转化率 相关性（BP §6.9.2① 模块3）──
  app.get('/api/advertiser/correlation', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ error: 'advertiser 必填（当前无任何广告主计划）' });
      res.json(await insights.correlation(adv, req.query.days));
    } catch (e) { res.status(500).json({ error: 'Internal server error', message: e.message }); }
  });

  return {
    routes: ['/api/advertiser/insights', '/api/growth-templates', '/api/growth-templates/:key',
      '/api/growth-templates/apply', '/api/network/ecpm-compare',
      '/api/auto-bid/config', '/api/auto-bid/learn', '/api/auto-bid/preview', '/api/auto-bid/value-tier',
      '/api/publisher/waterfall', '/api/advertiser/correlation'],
  };
};
