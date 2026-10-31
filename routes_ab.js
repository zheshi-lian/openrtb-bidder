/**
 * routes_ab.js —— ③ A/B 实验（bid_floor / demand_source / ecpm_weight 三组）
 * ---------------------------------------------------------------------------
 * 挂载方式（server.js，一行）：
 *   require('./routes_ab')({ app, pool, security, safeJson });
 *
 * 端点（全部仅 admin：实验改的是全网竞价参数，不是某个广告主自己的设置）：
 *   GET  /api/ab/experiments        实验列表（config 是 JSON 字符串，读取时解析回对象）
 *   POST /api/ab/experiments        建实验（kind 白名单：bid_floor / demand_source / ecpm_weight）
 *   PUT  /api/ab/experiments/:id    改名称 / config / 启停
 *   GET  /api/ab/results            按变体汇总曝光 / 胜出 / 收入
 *
 * 依赖：safeJson 由 ctx 注入 —— 它是 server.js 的通用 JSON 解析兜底，
 * 还被 routes_activity.js 等多个模块复用，不能复制一份（改口径会漂移）。
 */
module.exports = function register(ctx) {
  const { app, pool, security, safeJson } = ctx || {};
  if (!app || !pool || !security || !safeJson) throw new Error('[routes_ab] missing ctx: app/pool/security/safeJson');
  const AUTH = security.requireAuth('admin');

  app.get('/api/ab/experiments', AUTH, async (req, res) => {
    try {
      const [rows] = await pool.query('SELECT * FROM ab_experiments ORDER BY id DESC');
      res.json(rows.map(r => ({ ...r, config: safeJson(r.config) })));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/ab/experiments', AUTH, async (req, res) => {
    const b = req.body || {};
    if (!String(b.name || '').trim()) return res.status(400).json({ error: 'name 必填' });
    if (!['bid_floor', 'demand_source', 'ecpm_weight'].includes(b.kind)) return res.status(400).json({ error: 'kind 必须是 bid_floor / demand_source / ecpm_weight' });
    try {
      const [r] = await pool.query('INSERT INTO ab_experiments (name,kind,config,status) VALUES (?,?,?,?)',
        [String(b.name).trim(), b.kind, JSON.stringify(b.config || {}), 1]);
      res.json({ ok: true, id: r.insertId });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.put('/api/ab/experiments/:id', AUTH, async (req, res) => {
    const id = +req.params.id; const b = req.body || {};
    try {
      const set = [], val = [];
      if (b.name != null) { set.push('name=?'); val.push(String(b.name).trim()); }
      if (b.config != null) { set.push('config=?'); val.push(JSON.stringify(b.config)); }
      if (b.status != null) { set.push('status=?'); val.push(Number(b.status) ? 1 : 0); }
      if (!set.length) return res.status(400).json({ error: '无可更新字段' });
      val.push(id);
      await pool.query('UPDATE ab_experiments SET ' + set.join(',') + ' WHERE id=?', val);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  // 实验结果：按变体汇总曝光 / 胜出 / 收入
  app.get('/api/ab/results', AUTH, async (req, res) => {
    try {
      const [rows] = await pool.query(`SELECT exp_id, variant_key, COUNT(*) exposures,
        COALESCE(SUM(won),0) wins, COALESCE(SUM(price_micros),0)/1e6 revenue_cny
        FROM ab_exposure GROUP BY exp_id, variant_key ORDER BY exp_id, variant_key`);
      res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  return {
    routes: ['/api/ab/experiments', '/api/ab/experiments/:id', '/api/ab/results'],
  };
};
