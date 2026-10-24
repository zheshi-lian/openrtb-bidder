/**
 * Launchpad · AI 应用出海 MVP 验证场（一键加速器）HTTP 路由
 * ---------------------------------------------------------------
 * 背景：launchpad.js 已实现全链路逻辑（商店解析→市场推荐→素材包→建验证单→
 *   购买建计划→归因回传→验证报告），但 HTTP 路由从未挂载，/api/launchpad/* 全 404，
 *   "首投 <24h 一键加速器"实际不可用。这里补上路由（与 routes_growth/routes_network 同模式）。
 *
 * 挂载（server.js）：require('./routes_launchpad')({ app, pool, security, launchpad });
 *
 * 权限：套餐/方案/建单/购买/报告 = admin + advertiser（广告主自助）；
 *       解析 /analyze = admin + advertiser + publisher（开发者自助申报时用它识别自己 App 的品类与地区，
 *       只读、抓的是商店公开元数据，对 publisher 开放不引入越权）；
 *       归因回传 = 免令牌（外部合作伙伴 POST，凭据=事实源校验，同 mmp-postback/skan 口径）。
 */
module.exports = function register(ctx) {
  const { app, pool, security, launchpad } = ctx || {};
  if (!app || !pool || !security || !launchpad) throw new Error('[routes_launchpad] missing ctx: app/pool/security/launchpad');
  const LP = launchpad;
  const AUTH = security.requireAuth('admin', 'advertiser');
  // 开发者（媒体）自助申报应用时也要解析商店链接：解析结果用来自动补站点品类/地域（影响匹配与 eCPM）。
  const AUTH_ANALYZE = security.requireAuth('admin', 'advertiser', 'publisher');
  const scopeOf = (req) => String((req.account && (req.account.s || req.account.scope)) || '').trim();
  const whoOf = (req) => String((req.account && (req.account.u || req.account.username)) || '').trim();

  app.get('/api/launchpad/packages', AUTH, (req, res) => {
    res.json({ ok: true, packages: LP.listPackages() });
  });
  // ① 认识 App：URL → 商店元数据（复用 store_intel 合规取数）
  app.post('/api/launchpad/analyze', AUTH_ANALYZE, async (req, res) => {
    try {
      const b = req.body || {};
      res.json(await LP.analyzeApp({ appUrl: b.app_url || b.url, name: b.name, bundle: b.bundle }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ② 方案：市场推荐 + 卖点 A/B + 多形态素材包
  app.post('/api/launchpad/plan', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      const appMeta = await LP.analyzeApp({ appUrl: b.app_url || b.url, name: b.name, bundle: b.bundle });
      const plan = await LP.recommendPlan(appMeta, {
        budgetCny: b.budget_cny != null ? Number(b.budget_cny) : undefined,
        markets: b.markets != null ? Number(b.markets) : undefined,
      });
      const creatives = await LP.creativePlan(appMeta, plan);
      res.json({ ok: true, appMeta, plan, creatives });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ③ 建验证单草稿（购买时才真正建计划）
  app.post('/api/launchpad/create', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      const advertiser = (req.account && req.account.t === 'advertiser') ? scopeOf(req) : String(b.advertiser || '').trim();
      if (!advertiser) return res.status(400).json({ error: 'advertiser required' });
      const r = await LP.createRun({
        account: advertiser, operator: whoOf(req),
        appMeta: b.appMeta, plan: b.plan, pkgCode: b.pkg_code || b.pkgCode, creatives: b.creatives,
      });
      res.json({ ok: true, runId: r.runId, pkg: r.pkg });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ④ 购买 → 逐市场建真实计划 + 创意。三粒度生产规则：账号未授权生产扣费 → 强制 is_test=1，不产生真实计费。
  app.post('/api/launchpad/purchase', AUTH, async (req, res) => {
    try {
      const b = req.body || {};
      const runId = Number(b.runId || b.run_id || 0);
      if (!runId) return res.status(400).json({ error: 'runId required' });
      const [[run]] = await pool.query('SELECT account FROM launchpad_run WHERE id=?', [runId]).catch(() => [[]]);
      const adv = String((run && run.account) || scopeOf(req) || '');
      let isTest = true;
      try {
        const [[acc]] = await pool.query("SELECT producing_mode FROM accounts WHERE type='advertiser' AND scope=? LIMIT 1", [adv]);
        if (acc && Number(acc.producing_mode) === 1 && b.is_test === false) isTest = false;
      } catch (e) { /* 查不到按测试链路，安全优先 */ }
      res.json(await LP.purchase({ runId, isTest }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ⑤ 验证报告（分市场指标 + 卖点 A/B + 结论 + 归因接入）
  app.get('/api/launchpad/report/:runId', AUTH, async (req, res) => {
    try {
      const r = await LP.report(Number(req.params.runId));
      if (!r) return res.status(404).json({ error: 'run not found' });
      res.json(r);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/launchpad/runs', AUTH, async (req, res) => {
    try {
      const account = (req.account && req.account.t === 'advertiser') ? scopeOf(req) : String(req.query.account || '');
      res.json(await LP.listRuns(account, Number(req.query.limit) || 50));   // 契约：返回数组（与 verify_modules_abcd 一致）
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // ⑥ 归因回传：外部合作伙伴（AppsFlyer/Adjust/自研SDK）POST，免令牌、凭事实源校验 + 去重。
  app.all('/api/launchpad/attribution/postback', async (req, res) => {
    try {
      const q = req.query || {};
      const runId = Number(q.run || (req.body && req.body.run) || 0);
      res.json(await LP.ingestAttribution({
        runId, partner: q.partner || (req.body && req.body.partner),
        payload: req.body, query: q, ip: req.ip,
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/api/launchpad/packages', '/api/launchpad/analyze', '/api/launchpad/plan',
      '/api/launchpad/create', '/api/launchpad/purchase', '/api/launchpad/report/:runId',
      '/api/launchpad/runs', '/api/launchpad/attribution/postback'],
  };
};
