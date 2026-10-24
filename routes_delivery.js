/**
 * eCPM′ 交付引擎 HTTP 路由（BP §4.4 / 竞价排序策略层）
 * ---------------------------------------------------------------
 * 背景：delivery_engine.js 已实现打分/排序/因子解释/交付承诺，但 HTTP 路由从未挂载，
 *   /api/delivery/* 全 404（运营与广告主看不到"为什么这条赢/这条被降权"）。这里补上路由。
 *
 * 挂载（server.js）：require('./routes_delivery')({ app, pool, security, deliveryEngine });
 *
 * 口径（2026-10-19 收紧）：
 *   ① score/rank 是"只算不选"的 shadow 打分（默认 ECPM_PRIME_RANK=0，与既有规则双跑对照），
 *      可解释、可对照，不影响线上真实排序，除非显式开 ECPM_PRIME_RANK=1；
 *   ② 广告主只能看【自己】的计划因子/保障记录——否则是 IDOR（能按 campaignId 枚举他人消耗与转化）；
 *   ③ 原始权重/垂类参数只给 admin；广告主拿到的 status 只保留 rank/mode；
 *   ④ 赔付是商务承诺：自助 claim 仅 admin/运营，广告主侧只读 + 走 CSM/工单，避免无审核动账。
 */
module.exports = function register(ctx) {
  const { app, pool, security, deliveryEngine } = ctx || {};
  if (!app || !pool || !security || !deliveryEngine) throw new Error('[routes_delivery] missing ctx: app/pool/security/deliveryEngine');
  const DE = deliveryEngine;
  const AUTH = security.requireAuth('admin', 'advertiser');
  const ADMIN = security.requireAuth('admin');
  const FORMULA = "eCPM′ = 折算出价(basis) × 质量度(Q) × 交付系数(D) × 合规系数(C) − UX_cost";

  // ★ 广告主侧脱敏（2026-10-19）：排序权重不给广告主，只给"诊断结论"。
  //   为什么：score / rank / factors 会把 parts.ux.ux_weight（垂类 UX 权重，如金融 1.5、游戏 1.2）
  //   直接返回给广告主 —— 那是【平台侧的排序规则】，不是广告主自己的表现。
  //   对标竞品怎么做：
  //     · Google Ads：给"质量得分"1-10 的定性分 + 三个定性维度（预期点击率 / 广告相关性 /
  //       着陆页体验），公式与权重从不公开；
  //     · Meta：广告相关性诊断只给"高于 / 低于平均"的档位，不给数值；
  //     · AppLovin / 汇量：只给投放结果，不给因子明细。
  //   业界一致的边界是【可以解释为什么降权，不能给"改哪个数能加多少分"的坐标】——
  //   权重一旦可查就立刻变成博弈对象（换垂类 / 卡频次 / 卡阈值），反而伤害平台与老实投放的人。
  //   所以：D / C / UX 的【结果值】与各分项保留（那是我自己的表现，本来就该可解释），
  //         ux_weight 这类【平台规则参数】改为定性档位，admin 不受影响。
  function forAdvertiser(p) {
    if (!p || typeof p !== 'object') return p;
    var ux = p.parts && p.parts.ux;
    if (ux && typeof ux === 'object' && ux.ux_weight != null) {
      var w = Number(ux.ux_weight);
      delete ux.ux_weight;
      ux.ux_level = w >= 1.4 ? '偏高（本垂类对用户打扰更敏感）' : (w <= 0.9 ? '偏低' : '中等');
    }
    // 兜底：任何以 _weight 结尾的键都不外给广告主（防以后新增权重字段时漏改）
    ['delivery', 'compliance', 'ux'].forEach(function (k) {
      var g = p.parts && p.parts[k];
      if (!g || typeof g !== 'object') return;
      Object.keys(g).forEach(function (key) {
        if (/_weight$/i.test(key)) delete g[key];
      });
    });
    return p;
  }
  function isAdmin(req) { return req.account && req.account.t === 'admin'; }

  // 返回 { campaign } 或 { code }；广告主只能操作/查看自己的计划。
  async function ownCampaign(req, campaignId) {
    const cid = Number(campaignId);
    if (!cid) return { code: 400, error: 'invalid campaign id' };
    const [[c]] = await pool.query('SELECT id, advertiser FROM adv_campaign WHERE id=?', [cid]);
    if (!c) return { code: 404, error: 'campaign not found' };
    if (req.account.t !== 'admin' && String(c.advertiser) !== String(req.account.s)) {
      return { code: 403, error: '无权查看他人计划' };
    }
    return { campaign: c };
  }

  app.get('/api/delivery/status', AUTH, (req, res) => {
    const snap = DE.snapshot();
    if (req.account.t !== 'admin') {
      // 广告主不需要知道垂类权重、最小转化数等内部参数；只要知道"当前是否参与排序"。
      return res.json({
        ok: true, formula: FORMULA,
        on: { rank: !!(snap.on && snap.on.rank) },
        mode: snap.mode,
        note: snap.on && snap.on.rank
          ? 'eCPM′ 已开启排序；本页因子用于解释与试算。'
          : 'eCPM′ 当前为影子评估（只算不选），真实赢家仍按出价排序；本页仅用于诊断与试算。',
      });
    }
    res.json(Object.assign({ ok: true, formula: FORMULA }, snap));
  });

  // 单条打分：给 {sku, ctx} 返回 eCPM′ 与各系数（D 交付 / C 合规 / UX_cost）
  // 纯函数试算，不读真实计划数据；广告主可用。
  app.post('/api/delivery/score', AUTH, (req, res) => {
    try {
      const b = req.body || {};
      const out = DE.ecpmPrime(b.sku || {}, b.slot || {}, b.ctx || {});
      res.json(isAdmin(req) ? out : forAdvertiser(out));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 批量排序：按 eCPM′ 降序（证明"不再是谁出价高谁赢"）
  app.post('/api/delivery/rank', AUTH, (req, res) => {
    try {
      const b = req.body || {};
      const ranked = DE.rankByPrime(b.candidates || [], b.slot || {}, b.ctx || {});
      res.json({ ok: true, ranked: isAdmin(req) ? ranked : ranked.map(forAdvertiser) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 真实计划因子可解释（含优化提示 + oCPI/oCPA 交付承诺）
  app.get('/api/delivery/factors/:campaignId', AUTH, async (req, res) => {
    try {
      const own = await ownCampaign(req, req.params.campaignId);
      if (own.code) return res.status(own.code).json({ error: own.error });
      const f = await DE.explain(Number(req.params.campaignId));
      if (!f) return res.status(404).json({ error: 'campaign not found' });
      res.json(isAdmin(req) ? f : forAdvertiser(f));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 交付承诺记录列表（oCPI/oCPA 超标赔付保障）——契约：返回数组（与 verify_modules_abcd 一致）
  app.get('/api/delivery/guarantees', AUTH, async (req, res) => {
    try {
      // 广告主只能看自己的；admin 可按 ?advertiser= 过滤。
      const advertiser = req.account.t === 'advertiser'
        ? req.account.s
        : (req.query.advertiser || undefined);
      res.json(await DE.guarantees({ advertiser, limit: Number(req.query.limit) || 50 }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 交付承诺赔付（oCPI/oCPA 实际成本超目标 1.2 倍时，差额退回广告主余额）。
  // 仅 admin/运营可触发：赔付是商务承诺，必须有人审核，避免广告主自助动账。
  // 契约：evaluateGuarantee 会先做门禁（≥MIN_CONVERSIONS 转化才 eligible），
  //       未达标返回 { ok:false, reason:'NEED_MORE_CONVERSIONS', need_conversions } —— 不静默吞掉。
  app.post('/api/delivery/guarantee/claim/:campaignId', ADMIN, async (req, res) => {
    try { res.json(await DE.claimGuarantee(Number(req.params.campaignId))); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/api/delivery/status', '/api/delivery/score', '/api/delivery/rank',
      '/api/delivery/factors/:campaignId', '/api/delivery/guarantees',
      '/api/delivery/guarantee/claim/:campaignId'],
  };
};
