/**
 * routes_ecpm.js —— eCPM′ 引擎域（三层评测冷启动 / 归因回流 / 竞价排序）
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_ecpm')({ app, pool, ecpm, adSkuCatalog });
 *
 * 端点（公开演示口径，数据落在 sku_eval / sku_stats 两张演示表，不含账号与经营数据）：
 *   GET  /api/ecpm/catalog   广告库存品类目录（含冷启动评测分）
 *   POST /api/ecpm/eval      注册/更新某 SKU 的三层评测（L1 能力 / L2 效果 / L3 口碑）
 *   GET  /api/ecpm/evals     评测库一览（含样本量与 α 衰减）
 *   POST /api/ecpm/feedback  归因回流（T+30 商机判定回写）→ 行为数据累积
 *   POST /api/ecpm/reset     清空归因样本（重复演示"冷启动 → 学习接管"）
 *   POST /api/ecpm/rank      竞价排序：需求 + 候选 SKU + 版位 → 统一 eCPM′ 排序
 *
 * 2026-11-01 从 server.js 外置。依赖纪律：
 *   · ecpm（ecpm_engine）与 adSkuCatalog 由 ctx 注入 —— 后者在 server.js 的启动播种里也要用
 *     （清掉历史遗留的非广告品类后按目录重新 INSERT IGNORE），复制一份会出现"目录两版"。
 *   · numOr / enrichCandidates 是本域私有（全库无其它引用），随迁。
 */
module.exports = function register(ctx) {
  const { app, pool, ecpm, adSkuCatalog } = ctx || {};
  if (!app || !pool || !ecpm) throw new Error('[routes_ecpm] missing ctx: app/pool/ecpm');
  if (!Array.isArray(adSkuCatalog)) throw new Error('[routes_ecpm] missing ctx: adSkuCatalog');

  const numOr = (v, d) => (typeof v === 'number' ? v : d);

  // 用 DB 里的三层评测结果 + 归因样本回填候选 SKU：
  //   评测分(eval_score) = 冷启动先验；已积累的归因样本 = 行为数据，两者按 α 衰减融合（BP §2.6）
  async function enrichCandidates(candidates) {
    const ids = candidates.map((c) => c.skuId).filter(Boolean);
    if (!ids.length) return candidates;
    const [ev] = await pool.query('SELECT * FROM sku_eval WHERE sku_id IN (?)', [ids]);
    const [st] = await pool.query('SELECT * FROM sku_stats WHERE sku_id IN (?)', [ids]);
    const evMap = {}, stMap = {};
    ev.forEach((r) => (evMap[r.sku_id] = r));
    st.forEach((r) => (stMap[r.sku_id] = r));
    return candidates.map((c) => {
      const o = { ...c };
      const e = evMap[c.skuId];
      if (e) {
        o.evalScore = Number(e.eval_score);
        o.evalDetail = { l1: +e.l1, l2: +e.l2, l3: +e.l3 };
        if (!o.name) o.name = e.name;
      }
      const s = stMap[c.skuId];
      if (s) {
        o.nSamples = s.n_samples;
        o.successes = s.successes;
        o.failures = s.failures;
        // 行为数据 = 归因回流观测到的真实商机率（T+30）
        if (s.n_samples > 0) o.behaviorScore = s.successes / s.n_samples;
      }
      if (o.nSamples == null) o.nSamples = 0;
      if (o.successes == null) o.successes = 0;
      if (o.failures == null) o.failures = 0;
      return o;
    });
  }

  app.get('/api/ecpm/catalog', (_, res) => res.json({
    items: adSkuCatalog.map((s) => Object.assign({}, s, { evalScore: ecpm.composeEvalScore({ l1: s.l1, l2: s.l2, l3: s.l3 }) })),
    note: '广告库存品类目录；/api/ecpm/evals 返回库内实际评测记录（含行为回流样本）',
  }));

  // ① 注册/更新某服务包的三层评测结果（L1 能力 / L2 效果 / L3 口碑）→ 合成冷启动评测分
  app.post('/api/ecpm/eval', async (req, res) => {
    const { skuId, name, l1, l2, l3 } = req.body || {};
    if (!skuId) return res.status(400).json({ error: 'skuId required' });
    const evalScore = ecpm.composeEvalScore({ l1: numOr(l1, 0.5), l2: numOr(l2, 0.5), l3: numOr(l3, 0.5) });
    try {
      await pool.query(
        `INSERT INTO sku_eval (sku_id,name,l1,l2,l3,eval_score) VALUES (?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE name=VALUES(name), l1=VALUES(l1), l2=VALUES(l2), l3=VALUES(l3), eval_score=VALUES(eval_score)`,
        [skuId, name || skuId, numOr(l1, 0.5), numOr(l2, 0.5), numOr(l3, 0.5), evalScore]);
      res.json({ ok: true, skuId, evalScore, alpha: +ecpm.alpha(0).toFixed(3) });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ② 评测库一览（含已积累样本与 α 衰减状态）
  // 字段语义（避免"表/字段含义"歧义）：l1/l2/l3 = 静态分层评估分（演示表 sku_eval）；
  // nSamples/successes/failures = 行为回流样本（演示表 sku_stats）；alpha = Wilson 置信下界，
  // 随样本量升高。两表均为公开营销演示数据，不含任何账号/经营数据。
  // 注意：保持顶层为数组（demo 页面按数组消费），仅做「新增字段」式澄清，不改变结构。
  app.get('/api/ecpm/evals', async (_, res) => {
    try {
      const [ev] = await pool.query('SELECT * FROM sku_eval');
      const [st] = await pool.query('SELECT * FROM sku_stats');
      const sm = {}; st.forEach((x) => (sm[x.sku_id] = x));
      res.json(ev.map((r) => {
        const s = sm[r.sku_id] || { n_samples: 0, successes: 0, failures: 0 };
        const n = Number(s.n_samples) || 0, suc = Number(s.successes) || 0;
        return {
          skuId: r.sku_id, name: r.name, l1: +r.l1, l2: +r.l2, l3: +r.l3, evalScore: +r.eval_score,
          nSamples: n, successes: suc, failures: Number(s.failures) || 0,
          successRate: n ? +(suc / n).toFixed(4) : null, // 行为成功率（派生字段，n=0 时为 null）
          alpha: +ecpm.alpha(n).toFixed(3),
        };
      }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ③ 归因回流（T+30 商机判定回写）→ 行为数据累积，α 衰减后行为分接管排序
  app.post('/api/ecpm/feedback', async (req, res) => {
    const { skuId, converted } = req.body || {};
    if (!skuId) return res.status(400).json({ error: 'skuId required' });
    const ok1 = converted ? 1 : 0;
    try {
      await pool.query(
        `INSERT INTO sku_stats (sku_id,n_samples,successes,failures) VALUES (?,1,?,?)
         ON DUPLICATE KEY UPDATE n_samples=n_samples+1, successes=successes+?, failures=failures+?`,
        [skuId, ok1, 1 - ok1, ok1, 1 - ok1]);
      const [[s]] = await pool.query('SELECT * FROM sku_stats WHERE sku_id=?', [skuId]);
      res.json({
        ok: true, skuId, nSamples: s.n_samples,
        behaviorScore: s.n_samples ? +(s.successes / s.n_samples).toFixed(4) : null,
        alpha: +ecpm.alpha(s.n_samples).toFixed(3),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 清空某 SKU（或全部）的归因样本，便于重复演示"冷启动 → 学习接管"
  app.post('/api/ecpm/reset', async (req, res) => {
    const { skuId } = req.body || {};
    try {
      if (skuId) await pool.query('DELETE FROM sku_stats WHERE sku_id=?', [skuId]);
      else await pool.query('DELETE FROM sku_stats');
      res.json({ ok: true, reset: skuId || 'ALL' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ④ 竞价排序：组织需求事件 → 候选服务包 SKU（已回填评测+归因）→ 统一 eCPM' 排序
  app.post('/api/ecpm/rank', async (req, res) => {
    const { demand, candidates, slot, opts } = req.body || {};
    if (!Array.isArray(candidates) || !candidates.length) return res.status(400).json({ error: 'candidates[] required' });
    try {
      const enriched = await enrichCandidates(candidates);
      const out = ecpm.selectWinner(demand || {}, enriched, slot || {}, opts || {});
      res.json(out);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/api/ecpm/catalog', '/api/ecpm/eval', '/api/ecpm/evals',
      '/api/ecpm/feedback', '/api/ecpm/reset', '/api/ecpm/rank'],
  };
};
