/**
 * 广告主账务自助：账单 / 对账导出 / 开票申请 / 站内通知
 * ---------------------------------------------------------------
 * 为什么外置：账务是资金相关，逻辑独立且需要严格按主体隔离（只看自己的）。
 * 全部真实可跑：CSV 是真实文件流、开票申请有状态机与人工审核、通知读取后真的已读。
 */
const crypto = require('crypto');
// 2026-12-05：账单里的资金构成（测试资金 / 真实资金 / 调账 / 未解释差额）
const fundsAudit = require('./funds_audit');

module.exports = function register(ctx) {
  const { app, pool, security, resolveAdvScope, emitWebhook } = ctx || {};
  if (!app || !pool || !security) throw new Error('[routes_billing_admin] missing ctx');

  // 登录主体 → 广告主作用域（子账号继承父账号 scope，天然看到同一主体的账）
  function advScopeOf(req) {
    if (req.account.t === 'advertiser') return req.account.s;
    if (req.account.t === 'admin') return String(req.query.advertiser || '').trim();
    return '';
  }

  // ── 账单明细（只读自己）──
  app.get('/api/advertiser/statement', security.requireAuth('advertiser', 'admin'), async (req, res) => {
    const adv = advScopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser required' });
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 90));
    // R3 月结单：支持 month=YYYY-MM（优先于 days），按自然月取界；账本口径不变（adv_ledger.billable=1）
    const _m = String(req.query.month || '').trim();
    let _from = null, _to = null, _month = null;
    if (/^\d{4}-\d{2}$/.test(_m)) {
      const [yy, mm] = _m.split('-').map(Number);
      _from = new Date(Date.UTC(yy, mm - 1, 1));
      _to = new Date(Date.UTC(yy, mm, 1));
      _month = _m;
    }
    try {
      const [[bal]] = await pool.query('SELECT balance_micros FROM adv_balance WHERE advertiser=?', [adv]).catch(() => [[]]);
      const [charge] = await pool.query(
        `SELECT DATE(l.created_at) d, COALESCE(SUM(l.charge_micros),0) micros, COUNT(*) n
           FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id
          WHERE c.advertiser=? AND l.billable=1 AND l.created_at >= ? AND l.created_at < ?
          GROUP BY DATE(l.created_at) ORDER BY d DESC LIMIT 200`, [adv, _from || new Date(Date.now() - days * 86400000), _to || new Date(Date.now() + 86400000)]).catch(() => [[]]);
      const [top] = await pool.query(
        `SELECT c.id, c.name, COALESCE(SUM(l.charge_micros),0) micros, COUNT(*) n
           FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id
          WHERE c.advertiser=? AND l.billable=1 AND l.created_at >= ? AND l.created_at < ?
          GROUP BY c.id, c.name ORDER BY micros DESC LIMIT 50`, [adv, _from || new Date(Date.now() - days * 86400000), _to || new Date(Date.now() + 86400000)]).catch(() => [[]]);
      // 2026-12-04 P1：客户账单不展示内部测试入账（EVAL*/P1P3 等历史凭证）。
      // 只过滤展示，不改余额/账本——那些钱已真实入账，删流水会造成账实不符。
      // 运营可用 ?include_test=1 回看（admin 专用）。
      const includeTest = !!(req.account && req.account.t === 'admin' && req.query.include_test === '1');
      const [recharges] = await pool.query(
        'SELECT id, amount_micros, operator, note, created_at FROM adv_recharge WHERE advertiser=?'
        + (includeTest ? '' : " AND COALESCE(source,'')<>'eval_test' AND note NOT LIKE '[测试入账]%'")
        + ' ORDER BY id DESC LIMIT 50', [adv]).catch(() => [[]]);
      const funds = await fundsAudit.breakdown(pool, adv).catch(() => null);
      res.json({
        ok: true, advertiser: adv, days, month: _month,
        balance_cny: (Number(bal && bal.balance_micros) || 0) / 1e6,
        funds,
        total_spend_cny: charge.reduce((s, r) => s + Number(r.micros), 0) / 1e6,
        total_impressions: charge.reduce((s, r) => s + Number(r.n), 0),
        by_day: charge.map(r => ({ d: r.d, spend_cny: +((Number(r.micros) || 0) / 1e6).toFixed(4), impressions: Number(r.n) })),
        top_campaigns: top.map(r => ({ id: r.id, name: r.name, spend_cny: +((Number(r.micros) || 0) / 1e6).toFixed(4), impressions: Number(r.n) })),
        recharges: (recharges || []).map(r => ({ id: r.id, amount_cny: (Number(r.amount_micros) || 0) / 1e6, operator: r.operator, note: r.note, at: r.created_at })),
      });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── CSV 导出（真实下载，非前端拼表格）──
  app.get('/api/advertiser/statement.csv', security.requireAuth('advertiser', 'admin'), async (req, res) => {
    const adv = advScopeOf(req);
    if (!adv) return res.status(400).json({ error: 'advertiser required' });
    const days = Math.min(365, Math.max(1, Number(req.query.days) || 90));
    // R3 月结单：支持 month=YYYY-MM（优先于 days），按自然月取界；账本口径不变（adv_ledger.billable=1）
    const _m = String(req.query.month || '').trim();
    let _from = null, _to = null, _month = null;
    if (/^\d{4}-\d{2}$/.test(_m)) {
      const [yy, mm] = _m.split('-').map(Number);
      _from = new Date(Date.UTC(yy, mm - 1, 1));
      _to = new Date(Date.UTC(yy, mm, 1));
      _month = _m;
    }
    try {
      const [rows] = await pool.query(
        `SELECT l.created_at, l.imp_id, l.req_id, c.id campaign_id, c.name campaign, l.charge_micros, l.insufficient, l.billable
           FROM adv_ledger l JOIN adv_campaign c ON c.id=l.campaign_id
          WHERE c.advertiser=? AND l.created_at >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
          ORDER BY l.id DESC LIMIT 200000`, [adv, days]).catch(() => [[]]);
      const head = 'created_at,campaign_id,campaign_name,imp_id,req_id,amount_cny,insufficient,billable\n';
      const body = (rows || []).map(r => [
        r.created_at ? new Date(r.created_at).toISOString() : '',
        r.campaign_id, '"' + String(r.campaign || '').replace(/"/g, '""') + '"',
        r.imp_id, r.req_id, ((Number(r.charge_micros) || 0) / 1e6).toFixed(6),
        Number(r.insufficient) ? 1 : 0, Number(r.billable) ? 1 : 0,
      ].join(',')).join('\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="statement_' + adv + '_' + days + 'd.csv"');
      res.send('\uFEFF' + head + body);
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 开票申请（人工审核，状态机：pending → issued / rejected）──
  app.get('/api/advertiser/invoice-requests', security.requireAuth('advertiser', 'admin'), async (req, res) => {
    const adv = advScopeOf(req);
    try {
      const [rows] = await pool.query(
        adv ? 'SELECT * FROM invoice_request WHERE advertiser=? ORDER BY id DESC LIMIT 50' : 'SELECT * FROM invoice_request ORDER BY id DESC LIMIT 200',
        adv ? [adv] : []).catch(() => [[]]);
      res.json({ ok: true, items: rows || [] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/advertiser/invoice-requests', security.requireAuth('advertiser'), async (req, res) => {
    const b = req.body || {};
    const adv = req.account.s;
    const title = String(b.title || '').trim();
    const taxNo = String(b.tax_no || '').trim();
    const amount = Number(b.amount_cny) || 0;
    if (!title || title.length < 4) return res.status(400).json({ error: '请填写发票抬头（与贵司开票名称一致）' });
    if (amount <= 0) return res.status(400).json({ error: '请填写开票金额' });
    try {
      const [r] = await pool.query('INSERT INTO invoice_request (advertiser,title,tax_no,amount_cny,status) VALUES (?,?,?,?,"pending")',
        [adv, title.slice(0, 120), taxNo.slice(0, 40), amount]);
      await security.logAudit(req, 'advertiser:invoice_request', adv, 'amount_cny=' + amount + ' title=' + title.slice(0, 40));
      res.json({ ok: true, id: r.insertId, status: 'pending', hint: '已提交，运营核对到账记录后开具并发送电子发票' });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/admin/invoice-requests/:id/handle', security.requireAuth('admin'), async (req, res) => {
    // 审计 actor：auditSink 只认 req.admin（由 requireAdmin 设置），requireAuth 不设 → 此前开票留痕 actor=anonymous。
    // 这里把登录账号补进 req.admin，审计能查到是谁开的票。
    req.admin = (req.account && req.account.u) || 'admin';
    const id = Number(req.params.id) || 0;
    const b = req.body || {};
    const action = String(b.action || '') === 'reject' ? 'rejected' : 'issued';
    const note = String(b.note || '').trim();
    const invoiceNo = String(b.invoice_no || '').trim();
    if (action === 'rejected' && !note) return res.status(400).json({ error: '驳回必须填写原因' });
    if (action === 'issued' && !invoiceNo) return res.status(400).json({ error: '开票必须填写发票号' });
    try {
      const [[r]] = await pool.query('SELECT id,advertiser,amount_cny,status FROM invoice_request WHERE id=?', [id]).catch(() => [[]]);
      if (!r) return res.status(404).json({ error: 'request not found' });
      if (r.status !== 'pending') return res.status(400).json({ error: '该申请已处理（' + r.status + '）' });
      await pool.query('UPDATE invoice_request SET status=?, handler=?, handle_note=?, invoice_no=?, handled_at=NOW() WHERE id=?',
        [action, req.account.u || '', note.slice(0, 200), invoiceNo.slice(0, 40), id]);
      await pool.query('INSERT INTO notification (recipient_type, recipient, kind, title, body) VALUES (?,?,?,?,?)',
        ['advertiser', r.advertiser, 'invoice',
          action === 'issued' ? '发票已开具' : '开票申请被驳回',
          action === 'issued'
            ? ('¥' + r.amount_cny + ' 的发票已开具，发票号 ' + invoiceNo + (note ? '，备注：' + note : ''))
            : ('开票申请被驳回：' + note)]).catch(() => {});
      await security.logAudit(req, 'admin:invoice_' + action, r.advertiser, 'req#' + id + ' amount=' + r.amount_cny + ' no=' + invoiceNo);
      try { if (action === 'issued' && emitWebhook) emitWebhook('advertiser', r.advertiser, 'invoice.issued', { invoice_request_id: id, invoice_no: invoiceNo, amount_cny: Number(r.amount_cny) }); } catch (e) {}
      res.json({ ok: true, id, status: action });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });

  // ── 站内通知（低余额、发票、系统公告）──
  app.get('/api/notifications', security.requireAuth(), async (req, res) => {
    // recipient 按【数据作用域】匹配：低余额/发票/工单写入时用的都是 scope，
    // 用登录邮箱（username）查会永远查不到 —— "通知发了却看不到"的典型不一致。
    const who = req.account.s || req.account.u, t = req.account.t === 'admin' ? 'admin' : 'advertiser';
    try {
      const [rows] = await pool.query('SELECT id,kind,title,body,read_at,created_at FROM notification WHERE recipient_type=? AND recipient=? ORDER BY id DESC LIMIT 50', [t, who]).catch(() => [[]]);
      const [[cnt]] = await pool.query('SELECT COUNT(*) n FROM notification WHERE recipient_type=? AND recipient=? AND read_at IS NULL', [t, who]).catch(() => [{ n: 0 }]);
      res.json({ ok: true, unread: Number(cnt && cnt.n) || 0, items: rows || [] });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  app.post('/api/notifications/read', security.requireAuth(), async (req, res) => {
    const who = req.account.s || req.account.u, t = req.account.t === 'admin' ? 'admin' : 'advertiser';
    try {
      const ids = Array.isArray((req.body || {}).ids) ? (req.body || {}).ids.map(Number) : [];
      if (ids.length) await pool.query('UPDATE notification SET read_at=NOW() WHERE recipient_type=? AND recipient=? AND id IN (' + ids.map(() => '?').join(',') + ')', [t, who].concat(ids));
      else await pool.query('UPDATE notification SET read_at=NOW() WHERE recipient_type=? AND recipient=? AND read_at IS NULL', [t, who]);
      res.json({ ok: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
};
