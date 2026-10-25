/**
 * 家庭作业本 · 真实数据源公开代理（/api/family-live/*）
 * ---------------------------------------------------------------
 * 为什么单独一条前缀：/api/family/* 要求登录（钉钉拉取的自有家庭数据）。
 *   而这里的源是 qwenwork 家庭日历——它本身已是【公开只读】页面。
 *   qwenwork 未放开 CORS，浏览器直连会被同源策略拦，所以由本服务器代理一层：
 *   前端只调 /api/family-live/*，服务端去抓 qwenwork /api/data 再映射返回。
 *
 * ⚠ 路径必须用 /api/family-live（连字符），Express 的 app.use('/api/family')
 *   不会匹配 /api/family-live（前缀后必须紧跟 '/'），因此天然在鉴权前缀之外。
 *
 * 端点（均只读 / 本地记账）：
 *   GET  /api/family-live/status          真实班级(members) + 作业统计
 *   GET  /api/family-live/events          映射后的家庭日历事件（可 ?child= 过滤）
 *   POST /api/family-live/pull            { child?, force? } → 拉取事件
 *   POST /api/family-live/event-done      { id } → 本地标记完成（不回写 qwen）
 */
module.exports = function register(ctx) {
  const { app } = ctx || {};
  if (!app) throw new Error('[routes_family_live] missing ctx: app');
  const qwen = require('./family_qwenwork');

  app.get('/api/family-live/status', async (req, res) => {
    try { res.json(await qwen.status()); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.get('/api/family-live/events', async (req, res) => {
    try {
      const r = await qwen.pull({ child: String(req.query.child || '') || undefined });
      res.json({ ok: r.ok, events: r.items || [], error: r.error || '' });
    } catch (e) { res.status(500).json({ ok: false, error: e.message, events: [] }); }
  });

  app.post('/api/family-live/pull', async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await qwen.pull({ child: String(b.child || '') || undefined, force: !!b.force }));
    } catch (e) { res.status(500).json({ ok: false, error: e.message, items: [] }); }
  });

  app.post('/api/family-live/event-done', (req, res) => {
    try { res.json(qwen.markDone(String((req.body || {}).id || ''))); }
    catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });
};
