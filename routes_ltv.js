/**
 * pLTV 路由（BP §5.6 两步走）
 * ---------------------------------------------------------------
 * 为什么外置：2026-10-18 走查发现这四条路由在 server.js 里被整段删除，
 * 而 git HEAD 里本来就没有（未提交过）→ 无法用 git 恢复，只能按模块接口重写。
 * 收敛到独立文件后，server.js 只保留一行挂载，避免再次被误删。
 *
 * 边界纪律（写死在返回体里，防止下游拿它做不该做的事）：
 *   allowed_use    = ['estimation', 'pacing', 'budget_reference']
 *   forbidden_use  = ['billing', 'guarantee', 'make_good']
 *   样本不足时额外禁 'tower_training' —— 规则版代理不用于赔付、不用于承诺回收。
 */
const crypto = require('crypto');

// 用户级标识的加盐哈希：只存哈希，绝不存原始 ID / 设备号 / 任何内容
const SALT = process.env.LTV_SALT || 'applink-ltv-salt';
function subjectHash(subject) {
  return crypto.createHmac('sha256', SALT).update(String(subject || '')).digest('hex').slice(0, 64);
}

/**
 * 事件发生时间：没传就用"现在"，绝不落 NULL。
 * 为什么这条很关键：/api/ltv/revenue-summary 按 occurred_at 做时间窗过滤，
 * NULL 行会被永久排除（NULL >= 日期 恒为 false）→ 明明写了 6 条事件，
 * 汇总却一直返回 NO_REVENUE_EVENTS（2026-10-27 实测）。写入侧必须给默认值。
 */
function occurredAtOf(e) {
  const raw = (e && (e.occurred_at || e.occurredAt)) || '';
  if (raw) {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d;
  }
  return new Date();
}

module.exports = function register(ctx) {
  const { app, pool, security, ltvModel } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_ltv] missing ctx: app/pool/security');

  const AUTH = security.requireAuth('admin', 'advertiser', 'publisher');

  // 模块状态（是否可用 / 数据管道 / 边界）
  app.get('/api/ltv/status', AUTH, (req, res) => {
    try { res.json(ltvModel.status()); }
    catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 单次或批量预估：{ row } 或 { rows:[...] }，recovery 附加可承受 CPI
  app.post('/api/ltv/estimate', AUTH, (req, res) => {
    try {
      const b = req.body || {};
      const recovery = Number(b.recovery || 1);
      if (Array.isArray(b.rows)) {
        return res.json({
          ok: true, count: b.rows.length,
          rows: b.rows.map(r => Object.assign({}, ltvModel.estimate(r || {}), {
            affordable_cpi_cny: ltvModel.affordableCpi(r || {}, recovery),
          })),
        });
      }
      const row = b.row || b;
      const e = ltvModel.estimate(row);
      res.json(Object.assign({}, e, { affordable_cpi_cny: ltvModel.affordableCpi(row, recovery) }));
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 收入事件回传（订阅 / 续费 / 内购）：只落加盐哈希，不落任何原始标识
  // 支持两种形态：单条 {subject_hash,event_type,amount_cny} 或批量 {events:[...]}。
  // 批量是刚需：客户后端补数时一次几百条，逐条 POST 既不现实也会打爆连接池。
  app.post('/api/ltv/revenue-event', AUTH, async (req, res) => {
    const b = req.body || {};
    const advertiser = String(b.advertiser || (req.account && (req.account.s || req.account.scope)) || '').trim();
    const batch = Array.isArray(b.events) ? b.events : null;
    const amount = Number(b.amount_cny || b.amount || 0);
    const type = String(b.event_type || b.type || '').trim();
    if (!advertiser) return res.status(400).json({ error: 'advertiser required' });
    if (batch) {
      if (!batch.length) return res.status(400).json({ error: 'events 不能为空数组' });
      if (batch.length > 1000) return res.status(400).json({ error: '单批最多 1000 条' });
      let accepted = 0; const rejected = [];
      try {
        for (let i = 0; i < batch.length; i++) {
          const e = batch[i] || {};
          const t = String(e.event_type || e.type || '').trim();
          const amt = Number(e.amount_cny || e.amount || 0);
          if (!t || !(amt >= 0)) { rejected.push({ index: i, reason: !t ? 'event_type required' : 'amount_cny 必须 >= 0' }); continue; }
          await pool.query(
            'INSERT INTO user_revenue_event (advertiser, app_bundle, campaign_id, subject_hash, event_type, amount_cny, period_days, currency, occurred_at, source, raw_ref) ' +
            'VALUES (?,?,?,?,?,?,?,?,?,?,?)',
            [advertiser, String(e.app_bundle || b.app_bundle || ''), Number(e.campaign_id || b.campaign_id || 0),
             subjectHash(e.subject || e.user_id || e.subject_hash || ''), t, amt,
             Number(e.period_days || 30), String(e.currency || 'CNY'), occurredAtOf(e),
             String(e.source || b.source || 'api'), String(e.raw_ref || '')]);
          accepted++;
        }
      } catch (e2) { return res.status(500).json({ error: e2.message, accepted }); }
      return res.json({ ok: true, accepted, rejected, note: '仅存加盐哈希 subject_hash，未存任何原始标识' });
    }
    if (!(amount >= 0)) return res.status(400).json({ error: 'amount_cny must be >= 0' });
    if (!type) return res.status(400).json({ error: 'event_type required (subscribe/renewal/purchase/...)' });
    try {
      await pool.query(
        'INSERT INTO user_revenue_event (advertiser, app_bundle, campaign_id, subject_hash, event_type, amount_cny, period_days, currency, occurred_at, source, raw_ref) ' +
        'VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [advertiser, String(b.app_bundle || ''), Number(b.campaign_id || 0),
         subjectHash(b.subject || b.user_id || b.subject_hash || ''), type,
         amount, Number(b.period_days || 30), String(b.currency || 'CNY'),
         occurredAtOf(b), String(b.source || 'api'), String(b.raw_ref || '')]);
      res.json({ ok: true, accepted: 1, rejected: [], note: '仅存加盐哈希 subject_hash，未存任何原始标识' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // 汇总 → 规则版代理（续费率反推留存 / 人均付费摊 ARPDAU）
  app.get('/api/ltv/revenue-summary', AUTH, async (req, res) => {
    const advertiser = String(req.query.advertiser || (req.account && (req.account.s || req.account.scope)) || '').trim();
    const days = Math.max(1, Math.min(720, Number(req.query.days || 90)));
    if (!advertiser) return res.status(400).json({ error: 'advertiser required' });
    try {
      const [rows] = await pool.query(
        'SELECT COUNT(DISTINCT subject_hash) paying_users, ' +
        "SUM(CASE WHEN event_type IN ('subscribe','purchase') THEN 1 ELSE 0 END) subscribe_events, " +
        "SUM(CASE WHEN event_type = 'renewal' THEN 1 ELSE 0 END) renewal_events, " +
        'COALESCE(SUM(amount_cny),0) gross_cny, COALESCE(AVG(period_days),30) period_days ' +
        // COALESCE(occurred_at, created_at)：兼容修复前写入的 occurred_at IS NULL 的历史行
        // （写入侧已于 2026-10-27 修成必填默认值，但老数据不能凭空消失）
        'FROM user_revenue_event WHERE advertiser = ? AND COALESCE(occurred_at, created_at) >= NOW() - INTERVAL ? DAY',
        [advertiser, days]);
      const a = rows[0] || {};
      const e = ltvModel.fromRevenue(Object.assign({}, a, {
        industry: req.query.industry || '', period_days: Number(a.period_days) || 30,
      }));
      res.json(Object.assign({ ok: true, advertiser, days }, e));
    } catch (err) { res.status(500).json({ error: 'Internal server error', message: err.message }); }
  });

  return { routes: ['/api/ltv/status', '/api/ltv/estimate', '/api/ltv/revenue-event', '/api/ltv/revenue-summary'] };
};
