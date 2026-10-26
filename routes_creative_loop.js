/**
 * routes_creative_loop.js —— 需求③「创意自动迭代闭环」路由（/api/creative-auto/loop/*）
 * ---------------------------------------------------------------
 * 挂载方式（server.js，一行，紧跟 routes_creative_auto 之后：
 * 前缀 /api/creative-auto 的 requireAuth('admin','advertiser') 已在其上方注册，本模块直接继承）：
 *   const creativeLoop = require('./creative_loop');
 *   creativeLoop.attach ... （不需要 attach：所有函数显式传 deps）
 *   require('./routes_creative_loop')({ app, pool, security, loop: creativeLoop, deps: { pool, creativeAb, llm } });
 *
 * 端点：
 *   GET  /api/creative-auto/loop/status     调度器状态 + 配置 + 学习计数 + 调色板清单
 *   GET  /api/creative-auto/loop/config     读配置（advertiser 范围）
 *   PUT  /api/creative-auto/loop/config     写配置（enabled/mode/min_impressions/...）
 *   POST /api/creative-auto/loop/run        手动跑一轮（支持 dry_run 预演）
 *   GET  /api/creative-auto/loop/runs       运行历史（默认最近 30 条，含 detail 摘要）
 *   GET  /api/creative-auto/loop/learnings  学习记录（血缘 + delta + verdict）
 *
 * 权限：继承前缀中间件（admin + advertiser）；广告主的 advertiser 一律强制为本人 scope。
 */
module.exports = function register(ctx) {
  const { app, pool, security, loop, deps } = ctx || {};
  if (!app || !pool || !security || !loop) throw new Error('[routes_creative_loop] missing ctx: app/pool/security/loop');
  const runDeps = Object.assign({ pool }, deps || {});

  function scopeOf(req) {
    if (req.account && req.account.t === 'advertiser') return String(req.account.s || '');
    return String((req.body && req.body.advertiser) || req.query.advertiser || '').trim();
  }

  app.get('/api/creative-auto/loop/status', async (req, res) => {
    try { res.json(await loop.status(pool, scopeOf(req))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/creative-auto/loop/config', async (req, res) => {
    const adv = scopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（admin 需显式指定）' });
    try { res.json({ ok: true, cfg: await loop.getCfg(pool, adv) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.put('/api/creative-auto/loop/config', async (req, res) => {
    const adv = scopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（admin 需显式指定）' });
    try {
      const b = req.body || {};
      const patch = {};
      // 白名单必须与 creative_loop 的配置字段保持一致：2026-10-27 新增的 relative_gate /
      // image_mutations 曾漏在这里，导致 PUT 传了却静默丢弃（前端以为改了，实际没改）。
      // 新增配置字段时同步补这里，否则就是一个"能读不能写"的开关。
      ['enabled', 'mode', 'min_impressions', 'min_age_minutes', 'max_mutations_per_run', 'tone_mutations', 'copy_mutations', 'z_score', 'interval_minutes', 'relative_gate', 'image_mutations']
        .forEach(k => { if (b[k] !== undefined) patch[k] = b[k]; });
      if (patch.mode !== undefined && ['dry_run', 'live'].indexOf(String(patch.mode)) < 0) return res.status(400).json({ error: 'mode 需为 dry_run / live' });
      const cfg = await loop.setCfg(pool, adv, patch);
      try { await security.logAudit(req, 'creative:loop:config', adv, JSON.stringify(patch).slice(0, 300)); } catch (e) {}
      res.json({ ok: true, cfg });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.post('/api/creative-auto/loop/run', async (req, res) => {
    const b = req.body || {};
    const adv = scopeOf(req);
    const cid = Number(b.campaign_id);
    if (!cid) return res.status(400).json({ error: 'campaign_id required' });
    if (!adv) return res.status(400).json({ error: 'advertiser 必填（admin 需显式指定）' });
    try {
      const r = await loop.runCycle(runDeps, {
        advertiser: adv, campaign_id: cid,
        dry_run: b.dry_run == null ? undefined : (b.dry_run === 1 || b.dry_run === true || b.dry_run === '1'),
        trigger: 'manual',
      });
      if (!r.ok) return res.status(400).json(r);
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/creative-auto/loop/runs', async (req, res) => {
    try { res.json({ ok: true, runs: await loop.listRuns(pool, { advertiser: scopeOf(req), campaign_id: req.query.campaign_id, limit: req.query.limit }) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  app.get('/api/creative-auto/loop/learnings', async (req, res) => {
    try { res.json({ ok: true, learnings: await loop.listLearnings(pool, { advertiser: scopeOf(req), campaign_id: req.query.campaign_id, limit: req.query.limit }) }); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });
};
