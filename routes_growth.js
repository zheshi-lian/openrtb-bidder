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
  const { app, pool, security, resolveAdvScope, insights, autoBid, growthTemplate } = ctx || {};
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
      const total = rows.reduce((s, x) => s + Number(x.bids || 0), 0);
      const data = rows.map(x => Object.assign({}, x, {
        win_rate: Number(x.bids) ? +((Number(x.wins) / Number(x.bids)) * 100).toFixed(2) : 0,
        bid_share: total ? +((Number(x.bids) / total) * 100).toFixed(2) : 0,
      }));
      res.json({
        ok: true, days, rows: data,
        note: data.length ? '' : '暂无多 Network 报价数据（bid_bid_log 为空）：接入外部 Network 或开启并行竞价后这里才有数',
        readme: 'avg_cpm_cny = 该需求方平均报价(元/千次)；win_rate = 胜出率；bid_share = 参拍占比。用于判断"谁在给高价"',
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
