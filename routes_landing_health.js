/**
 * routes_landing_health.js —— R1 落地页健康（广告主侧）
 * ---------------------------------------------------------------
 * 挂载（server.js，一行）：
 *   require('./routes_landing_health')({ app, pool, security, resolveAdvScope });
 *
 *   GET  /api/advertiser/landing-health   广告主全部在用落地页：最新分 + 趋势 + diff + 建议
 *   POST /api/advertiser/landing-check    手动体检一个 URL（走 runSeoCheck，含 SSRF 防护，落库）
 *
 * 权限口径：广告主只看自己（adv_campaign.advertiser=? 圈定 URL 集合，越权看不见）。
 * 数据纪律：所有体检结果统一落 landing_check（landing_health.recordCheck），时间序列是资产。
 */
module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_landing_health] missing ctx: app/pool/security');
  const landingHealth = require('./landing_health');
  const seoCheckMod = require('./routes_seo_check');
  const ADV = security.requireAuth('admin', 'advertiser');

  // 账户在用的落地页集合（建计划时登记的 landing_url，去重）
  async function advertiserLandingUrls(adv) {
    const [rows] = await pool.query(
      `SELECT DISTINCT TRIM(landing_url) url FROM adv_campaign
        WHERE advertiser=? AND landing_url<>'' ORDER BY url LIMIT 50`, [adv]).catch(() => [[]]);
    // 2026-11-20 走查 P3：夹具计划的内网 landing_url（127.0.0.1 等）不再进健康视图/巡检——
    // 永远显示未体检的纯噪音行。
    return (rows || []).map(r => String(r.url || '').trim()).filter(u => u && landingHealth.isPublicLandingUrl(u));
  }

  app.get('/api/advertiser/landing-health', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ ok: false, error: '当前账户没有广告主计划' });
      const urls = await advertiserLandingUrls(adv);
      const pages = await landingHealth.healthView(pool, urls);
      const checked = pages.filter(p => p.score != null);
      res.json({
        ok: true, advertiser: adv, total: pages.length, checked: checked.length,
        avg_score: checked.length ? Math.round(checked.reduce((a, p) => a + p.score, 0) / checked.length) : null,
        pages,
        note: '健康分影响 eCPM′ 质量度（0.9–1.05 微调，缺数据=中性）；分差 = 最近两次体检变化。',
      });
    } catch (e) { res.status(500).json({ ok: false, error: e.message }); }
  });

  app.post('/api/advertiser/landing-check', ADV, async (req, res) => {
    try {
      const adv = await resolveAdvScope(req);
      if (!adv) return res.status(400).json({ ok: false, error: '当前账户没有广告主计划' });
      const raw = String((req.body || {}).url || '').trim();
      if (!raw) return res.status(400).json({ ok: false, error: 'url 必填' });
      const u = landingHealth.normalizeUrl(raw); // 仅用于规范化校验提示；真实抓取走 runSeoCheck
      // 2026-11-20 走查 P1-2：手动体检与巡检同一映射（自有域名走源站直连，防 CF 网络污染健康分）
      const data = await seoCheckMod.runSeoCheck(raw, seoCheckMod.selfSiteOverride());
      await landingHealth.recordCheck(pool, { url: data.url || raw, score: data.finalScore, findings: data, source: 'console', advertiser: adv });
      res.json(Object.assign({ ok: true, recorded: true }, data));
    } catch (e) { res.status(400).json({ ok: false, error: e.message }); }
  });
};
