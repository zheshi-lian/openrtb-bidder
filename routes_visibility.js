/**
 * routes_visibility.js —— R3 AI 答案可见性（admin：时序资产看板）
 * ---------------------------------------------------------------
 * 挂载（server.js，一行）：
 *   require('./routes_visibility')({ app, pool, security });
 *
 *   GET  /api/admin/visibility        汇总：每个 prompt 的提及率/趋势 + 总口径
 *   POST /api/admin/visibility/run    手动补跑 N 条（force=true 忽略 30 天门控）
 *
 * 权限：仅 admin——这是内部资产（积累期，不对外、不收费，口径如实标注「LLM 提及度」代理指标）。
 */
module.exports = function register(ctx) {
  const { app, pool, security } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_visibility] missing ctx: app/pool/security');
  const visibility = require('./visibility');
  const llm = require('./llm');
  const ADMIN = security.requireAuth('admin');

  app.get('/api/admin/visibility', ADMIN, async (req, res) => {
    try {
      const s = await visibility.summary(pool);
      res.json({ ok: true, ...s,
        engine_note: '口径：LLM 提及度（平台接入 LLM 的模拟答案引擎，无实时检索），不是 Perplexity/ChatGPT 实测引用率；' +
          'engine 字段区分数据段，未来接真实引擎后同表并存、分段统计。' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/admin/visibility/run', ADMIN, async (req, res) => {
    try {
      const b = req.body || {};
      const r = await visibility.visibilityTick(pool, llm.chat, {
        limit: Math.min(Number(b.limit) || 3, 10),
        force: !!b.force,
      });
      res.json(r);
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
