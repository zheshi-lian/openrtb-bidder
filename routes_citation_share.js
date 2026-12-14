/* routes_citation_share.js —— 真实 AI 引擎引用监测 / 引用份额（GEO 第③层能力）
 *
 * 与 visibility.js 的 llm-sim 分开：这里只写 engine='perplexity:*' 且
 * context_source='real_engine' 的行，无 API key 时明确失败，不落模拟值。
 */
'use strict';

module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_citation_share] missing ctx');
  const cs = require('./citation_share');
  const ADMIN = security.requireAuth('admin');
  const VIEW = security.requireAuth('admin', 'advertiser');

  app.get('/api/geo/citation/engines', ADMIN, (req, res) => {
    res.json({ ok: true, engines: cs.engines(), note: '真实引擎需配置对应 API key；未配置时不采样、不冒充。' });
  });

  app.post('/api/geo/citation/sample', ADMIN, async (req, res) => {
    try {
      const b = req.body || {};
      const r = await cs.sample(pool, { engine: b.engine, limit: b.limit, force: b.force });
      if (!r.ok && r.reason === 'NO_API_KEY') {
        return res.status(400).json({ ok: false, error: '未配置真实引擎 API key', need: r.need });
      }
      if (!r.ok) return res.status(502).json({ ok: false, error: r.reason, detail: r.errors });
      res.json(r);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.get('/api/geo/citation/share', VIEW, async (req, res) => {
    try {
      const r = await cs.shareOf(pool, { days: req.query.days, engine: req.query.engine });
      res.json(r);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
