/**
 * eCPM′ 交付引擎 HTTP 路由（BP §4.4 / 竞价排序策略层）
 * ---------------------------------------------------------------
 * 背景：delivery_engine.js 已实现打分/排序/因子解释/交付承诺，但 HTTP 路由从未挂载，
 *   /api/delivery/* 全 404（运营与广告主看不到"为什么这条赢/这条被降权"）。这里补上路由。
 *
 * 挂载（server.js）：require('./routes_delivery')({ app, pool, security, deliveryEngine });
 *
 * 口径：score/rank 是"只算不选"的 shadow 打分（默认 ECPM_PRIME_RANK=0，与既有规则双跑对照），
 *       可解释、可对照，不影响线上真实排序，除非显式开 ECPM_PRIME_RANK=1。
 */
module.exports = function register(ctx) {
  const { app, pool, security, deliveryEngine } = ctx || {};
  if (!app || !pool || !security || !deliveryEngine) throw new Error('[routes_delivery] missing ctx: app/pool/security/deliveryEngine');
  const DE = deliveryEngine;
  const AUTH = security.requireAuth('admin', 'advertiser');
  const FORMULA = "eCPM′ = 折算出价(basis) × 质量度(Q) × 交付系数(D) × 合规系数(C) − UX_cost";

  app.get('/api/delivery/status', AUTH, (req, res) => {
    res.json(Object.assign({ ok: true, formula: FORMULA }, DE.snapshot()));
  });
  // 单条打分：给 {sku, ctx} 返回 eCPM′ 与各系数（D 交付 / C 合规 / UX_cost）
  app.post('/api/delivery/score', AUTH, (req, res) => {
    try {
      const b = req.body || {};
      res.json(DE.ecpmPrime(b.sku || {}, b.slot || {}, b.ctx || {}));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 批量排序：按 eCPM′ 降序（证明"不再是谁出价高谁赢"）
  app.post('/api/delivery/rank', AUTH, (req, res) => {
    try {
      const b = req.body || {};
      res.json({ ok: true, ranked: DE.rankByPrime(b.candidates || [], b.slot || {}, b.ctx || {}) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 真实计划因子可解释（含优化提示 + oCPI/oCPA 交付承诺）
  app.get('/api/delivery/factors/:campaignId', AUTH, async (req, res) => {
    try {
      const f = await DE.explain(Number(req.params.campaignId));
      if (!f) return res.status(404).json({ error: 'campaign not found' });
      res.json(f);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 交付承诺记录列表（oCPI/oCPA 超标赔付保障）——契约：返回数组（与 verify_modules_abcd 一致）
  app.get('/api/delivery/guarantees', AUTH, async (req, res) => {
    try {
      res.json(await DE.guarantees({ advertiser: req.query.advertiser, limit: Number(req.query.limit) || 50 }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 交付承诺赔付（oCPI/oCPA 实际成本超目标 1.2 倍时，差额自动退回广告主余额）。
  // 契约：evaluateGuarantee 会先做门禁（≥MIN_CONVERSIONS 转化才 eligible），
  //       未达标返回 { ok:false, reason:'NEED_MORE_CONVERSIONS', need_conversions } —— 不静默吞掉。
  app.post('/api/delivery/guarantee/claim/:campaignId', AUTH, async (req, res) => {
    try { res.json(await DE.claimGuarantee(Number(req.params.campaignId))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/api/delivery/status', '/api/delivery/score', '/api/delivery/rank',
      '/api/delivery/factors/:campaignId', '/api/delivery/guarantees',
      '/api/delivery/guarantee/claim/:campaignId'],
  };
};
