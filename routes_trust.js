/**
 * routes_trust.js —— 信任层：sellers.json / ads.txt / app-ads.txt / 供给链自查
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_trust')({ app, security, trust, normalizeDomain });
 *
 * 端点：
 *   GET  /ads.txt                       本平台作为卖方的 ads.txt（公网只读，买方采买前必查）
 *   GET  /app-ads.txt                   同上，App 库存版
 *   GET  /sellers.json                  IAB sellers.json（1 小时缓存：清完脏数据不能让买方等一周）
 *   GET  /api/trust/sellers-audit       运营审计：某个媒体为什么没进 sellers.json
 *   POST /api/trust/crawl/:domain       现场抓取该域的 ads.txt / app-ads.txt
 *   GET  /api/trust/status/:domain      供给链状态（授权是否成立）
 *   POST /api/admin/trust/normalize-seller-ids   运营：统一 seller_id + 清理测试行
 *
 * 2026-11-01 收口：此前这些端点散在三处 —— 公网三件套与 /api/trust/* 内联在 server.js，
 * 而 /api/admin/trust/normalize-seller-ids 挂在 routes_ads_txt.js 里（跨文件找不着）。
 * 现在「信任层」一个域进一个文件；routes_ads_txt.js 只留媒体自助的 ads.txt 生成/校验。
 *
 * 依赖：trust 模块与 normalizeDomain 由 ctx 注入（server.js 另有大量调用者，不能随迁）。
 * trustDomainAllowed 是本域私有的归属判定（媒体只能查/爬自己的域），随迁。
 */
module.exports = function register(ctx) {
  const { app, security, trust, normalizeDomain } = ctx || {};
  if (!app || !security || !trust || !normalizeDomain) {
    throw new Error('[routes_trust] missing ctx: app/security/trust/normalizeDomain');
  }

  // 公网只读三件套（买方采买前必查）
  app.get('/ads.txt', (_, res) => { res.type('text/plain'); res.send(trust.adsTxtContent()); });
  app.get('/app-ads.txt', (_, res) => { res.type('text/plain'); res.send(trust.appAdsTxtContent()); });
  app.get('/sellers.json', async (_, res) => {
    const body = await trust.sellersJson();
    // 缓存策略必须显式：不设 cache-control 时买方会按【7 天】缓存自己的抓取结果——
    // 意味着我们清完脏数据后，对方要一周后才看得到。定 1 小时：既能被缓存，又不至于让变更卡一周。
    res.set('Cache-Control', 'public, max-age=3600');
    res.json(body);
  });

  // 运营审计：为什么某个媒体没进 sellers.json（公开文件里不能放排除原因——那等于把内部问题摊给买方）
  app.get('/api/trust/sellers-audit', security.requireAuth('admin'), async (req, res) => {
    try {
      await trust.sellersJson();   // 先生成一次，保证审计数据与当前库一致
      res.json(trust.sellersAudit());
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 供给链自查：管理员可查任意域；媒体只能查/爬「自己的」域（合规：只抓媒体自己声明的站点）
  function trustDomainAllowed(req, d) {
    const who = req.account || {};
    if (who.t === 'admin') return true;
    if (who.t === 'publisher') return String(who.s || '').toLowerCase() === String(d || '').toLowerCase();
    return false;
  }
  app.post('/api/trust/crawl/:domain', security.requireAuth('admin', 'publisher'), async (req, res) => {
    const d = normalizeDomain(decodeURIComponent(req.params.domain));
    if (!trustDomainAllowed(req, d)) return res.status(403).json({ error: '无权查询他人域名的供给链' });
    try {
      const a = await trust.crawl(d, 'ads.txt');
      const b = await trust.crawl(d, 'app-ads.txt');
      res.json({ domain: d, ads_txt: a, app_ads_txt: b, supply_chain: await trust.supplyChainStatus(d) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.get('/api/trust/status/:domain', security.requireAuth('admin', 'publisher'), async (req, res) => {
    const d = normalizeDomain(decodeURIComponent(req.params.domain));
    if (!trustDomainAllowed(req, d)) return res.status(403).json({ error: '无权查询他人域名的供给链' });
    try { res.json(await trust.supplyChainStatus(d)); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 运营：seller_id 格式统一（'1' 与 'Saa24a4cd56' 曾混用）+ 清理测试行；默认 dry_run
  app.post('/api/admin/trust/normalize-seller-ids', security.requireAuth('admin'), async (req, res) => {
    try {
      const apply = req.query.apply === '1' || req.query.apply === 'true' || (req.body && req.body.apply === true);
      const r = await trust.normalizeSellerIds({ apply });
      if (apply && security.logAudit) {
        security.logAudit(req, 'admin:normalize-seller-ids', r.our_domain,
          'updated=' + r.updated + ' deleted=' + r.deleted).catch(() => {});
      }
      res.json({ ...r, note: apply ? '已落库' : 'dry_run：只报告不落库，确认后加 ?apply=1' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/ads.txt', '/app-ads.txt', '/sellers.json', '/api/trust/sellers-audit',
      '/api/trust/crawl/:domain', '/api/trust/status/:domain', '/api/admin/trust/normalize-seller-ids'],
  };
};
